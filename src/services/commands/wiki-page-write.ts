import { sql } from 'drizzle-orm'
import { Option, Predicate } from 'effect'

import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SQL_NULL, schema } from '#db'
import type { drizzle } from '#db'

import { ConflictError, ValidationError, validationIssues } from './errors.ts'
import type { ServiceCtx } from './types.ts'
import type { WikiFrontmatterMeta } from './wiki-frontmatter.ts'
import { foldWikiTitle } from './wiki-links.ts'
import type { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'

const STALE_WRITE_PATTERN = new RegExp(
  `${asciiCaseInsensitiveSource('malformed JSON')}|${asciiCaseInsensitiveSource('__projektor_stale_wiki_write__')}`,
  'u',
)

export const buildWikiPageUpdateSet = function buildWikiPageUpdateSet(
  now: number,
  updatedById: string,
  fields: Readonly<{
    title?: string
    content?: string
    parentId?: string | null
    slug?: string
    meta?: WikiFrontmatterMeta
  }>,
): Record<string, unknown> {
  // PROJ-919: every page write bumps the version the write guard compares.
  const setData: Record<string, unknown> = {
    updatedAt: now,
    updatedById,
    version: sql`${schema.wikiPages.version} + 1`,
  }
  if (Predicate.isNotNullish(fields.title)) {
    setData.title = fields.title
    // PROJ-818
    setData.titleFold = foldWikiTitle(fields.title)
  }
  if (Predicate.isNotNullish(fields.content)) {
    setData.content = fields.content
  }
  const parent = Option.fromUndefinedOr(fields.parentId)
  if (Option.isSome(parent)) {
    setData.parentId = parent.value
  }
  if (Predicate.isNotNullish(fields.slug)) {
    setData.slug = fields.slug
  }
  /*
   * PROJ-488: only reparsed (and only overwritten) when content changes — a
   * title/parent/slug-only update leaves the page's existing frontmatter metadata as-is.
   */
  if (Predicate.isNotNullish(fields.meta)) {
    Object.assign(setData, {
      type: fields.meta.type,
      tags: fields.meta.tags,
      status: fields.meta.status,
      verifiedAt: fields.meta.verifiedAt,
      verifiedBy: fields.meta.verifiedBy,
      owners: fields.meta.owners,
      verifyInterval: fields.meta.verifyInterval,
      isTemplate: fields.meta.isTemplate,
    })
  }
  return setData
}

/*
 * PROJ-869: content can be up to the wiki page size cap, and is already persisted in
 * wiki_pages, wiki_revisions and the FTS index — storing it a 4th time in `diff` (times
 * every workspace's `activity` retention window) is the dominant source of table growth,
 * and it's read back in full by list_wiki_changes for every row even though only
 * "deleted" events use `diff` at all (services/wiki-watchers.ts). Record just that
 * content changed; the actual before/after text lives in wiki_revisions.
 */
export const buildWikiPageUpdateDiff = function buildWikiPageUpdateDiff(
  fields: Readonly<{
    title?: string
    content?: string
  }>,
): Record<string, unknown> {
  const diff: Record<string, unknown> = {}
  if (Predicate.isNotNullish(fields.title)) {
    diff.title = fields.title
  }
  if (Predicate.isNotNullish(fields.content)) {
    diff.contentChanged = true
  }
  return diff
}

/*
 * PROJ-511: converts an un-awaited drizzle query builder (insert/update/delete) into a
 * raw D1PreparedStatement, so it can sit in the same ctx.db.batch() array as hand-written
 * SQL (wiki_fts/wiki_links) — batch() is D1's native API and only accepts
 * D1PreparedStatement, not drizzle's own query builders.
 */
export const toD1Statement = function toD1Statement(
  ctx: ServiceCtx,
  query: Readonly<{ sql: string; params: unknown[] }>,
): D1PreparedStatement {
  return ctx.db.prepare(query.sql).bind(...query.params)
}

/*
 * PROJ-810: the write guard. A batch's UPDATE used to filter only on `id`, so two
 * writers that both read content C could both pass the revision check and the second
 * silently reverted the first. This statement goes first in every content-write batch:
 * if the page's content is no longer what the caller read, it raises (json() on a
 * non-JSON literal errors, and CASE only evaluates that branch when stale), which rolls
 * back the whole batch; writeGuarded turns that into a 409.
 */
const STALE_WRITE_MARKER = '__projektor_stale_wiki_write__'

/*
 *
 * PROJ-919: content alone missed metadata-only races — two writes that only changed
 * title, slug or parent both passed and the second silently won. The guard now also
 * compares the row's `version`, which every write to wiki_pages bumps, so any write
 * that landed after the caller's read (metadata, trash, reparent) fails it.
 */
export type GuardedPage = Readonly<{ id: string; content: string; version: number }>

export class StaleWikiWriteError extends Error {
  public override name = 'StaleWikiWriteError'
}

/*
 * PROJ-484: id of the most recently created revision for a page, or null if the page
 * has never been edited (no revision row exists yet). This is the "current revision"
 * pointer optimistic-locking compares a caller's baseRevisionId against — each content
 * edit inserts a new revision snapshotting the pre-edit state, which moves this
 * pointer forward, so a stale baseRevisionId always fails the equality check below.
 * Raw SQL (not drizzle) so the ORDER BY can tiebreak on rowid: createdAt is unix
 * SECONDS (repo convention), so two edits within the same second tie on it, and only
 * rowid (monotonic insertion order) reliably picks the most recently inserted row.
 * TOCTOU note: this read, the later revision insert, and the page update are not
 * wrapped in one transaction/batch, so two concurrent writers who both read the same
 * baseRevisionId can both pass this check and both succeed (last one wins on the page
 * row, though each still gets its own revision snapshot). Acceptable for now — same
 * class of race already accepted elsewhere in this file (slug availability, issue
 * numbering) — but note it here since "optimistic locking" implies stronger.
 */
export const getLatestRevisionId = async function getLatestRevisionId(
  db: D1Database,
  pageId: string,
): Promise<string | null> {
  const row = await db
    .prepare('SELECT id FROM wiki_revisions WHERE page_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .bind(pageId)
    .first<{ id: string }>()
  return row?.id ?? null
}
const staleWriteGuard = function staleWriteGuard(ctx: ServiceCtx, page: GuardedPage): D1PreparedStatement {
  return ctx.db
    .prepare(
      `SELECT CASE WHEN EXISTS (
			   SELECT 1 FROM wiki_pages
			   WHERE id = ? AND workspace_id = ? AND content = ? AND version = ?
			 ) THEN 1 ELSE json('${STALE_WRITE_MARKER}') END`,
    )
    .bind(page.id, ctx.workspaceId, page.content, page.version)
}
const isStaleWriteError = function isStaleWriteError(error: unknown): boolean {
  return Predicate.isError(error) && STALE_WRITE_PATTERN.test(error.message)
}
export const batchGuarded = async function batchGuarded(
  ctx: ServiceCtx,
  page: GuardedPage,
  statements: Readonly<D1PreparedStatement[]>,
): Promise<void> {
  try {
    await ctx.db.batch([staleWriteGuard(ctx, page), ...statements])
  } catch (caughtError) {
    if (isStaleWriteError(caughtError)) {
      throw new StaleWikiWriteError()
    }
    throw caughtError
  }
}

export const staleConflict = function staleConflict(currentRevisionId: string | null): ConflictError {
  return new ConflictError('Wiki page was modified by another write; re-read and retry', { currentRevisionId })
}

/*
 * PROJ-484: content to diff a conflicting write's base against. Revisions snapshot
 * PRE-edit content, so the content the caller actually had for revision pointer R is
 * held by the NEXT-newer revision's snapshot (R's own `content` column is the state
 * *before* R, i.e. one edit further back) — falling back to the page's live content
 * when R is the latest revision. `null` means the caller read the page before it had
 * ever been revised, so the oldest revision's snapshot (the first edit's pre-change
 * content) is the base. An unknown/garbage baseRevisionId doesn't belong to this page
 * and can't be resolved to any content, so it's rejected rather than silently diffed
 * against an empty string (which would render as "everything added").
 */
export const resolveBaseContent = async function resolveBaseContent(
  db: D1Database,
  page: GuardedPage,
  baseRevisionId: string | null,
): Promise<string> {
  if (Predicate.isNullish(baseRevisionId)) {
    const row = await db
      .prepare('SELECT content FROM wiki_revisions WHERE page_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1')
      .bind(page.id)
      .first<{ content: string }>()
    return row?.content ?? ''
  }
  const baseRow = await db
    .prepare('SELECT created_at as createdAt, rowid FROM wiki_revisions WHERE id = ? AND page_id = ?')
    .bind(baseRevisionId, page.id)
    .first<{ createdAt: number; rowid: number }>()
  if (!baseRow) {
    throw new ValidationError(validationIssues(['baseRevisionId does not belong to this page'], {}))
  }
  const nextRow = await db
    .prepare(
      `SELECT content FROM wiki_revisions
			 WHERE page_id = ? AND (created_at > ? OR (created_at = ? AND rowid > ?))
			 ORDER BY created_at ASC, rowid ASC LIMIT 1`,
    )
    .bind(page.id, baseRow.createdAt, baseRow.createdAt, baseRow.rowid)
    .first<{ content: string }>()
  return nextRow?.content ?? page.content
}

/*
 * PROJ-524: append_to_page skips the section-conflict check entirely (there's no
 * section to compare against — see patchWikiPage's comment for the actual, unresolved
 * race this leaves), but a non-null baseRevisionId
 * still needs to actually belong to this page, same as the section ops' base-content
 * lookup (resolveBaseContent) rejects a foreign/garbage id. Unlike resolveBaseContent,
 * this never needs the base content itself (append never diffs against it), so it's a
 * plain existence check rather than resolving a snapshot.
 */
export const assertRevisionBelongsToPage = async function assertRevisionBelongsToPage(
  db: D1Database,
  pageId: string,
  baseRevisionId: string | null,
): Promise<void> {
  if (Predicate.isNullish(baseRevisionId)) {
    return
  }
  const baseRow = await db
    .prepare('SELECT id FROM wiki_revisions WHERE id = ? AND page_id = ?')
    .bind(baseRevisionId, pageId)
    .first<{ id: string }>()
  if (!baseRow) {
    throw new ValidationError(validationIssues(['baseRevisionId does not belong to this page'], {}))
  }
}

export const buildWikiRevisionStatement = function buildWikiRevisionStatement(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    now,
    page,
    readSummary,
  }: Readonly<{
    now: number
    page: Pick<Awaited<ReturnType<typeof resolvePageByIdOrSlug>>, 'id' | 'content' | 'title'>
    readSummary: () => string | undefined
  }>,
): D1PreparedStatement {
  const insertRevision = orm.insert(schema.wikiRevisions)
  const revisionValues = fieldsInOrder([
    ['id', crypto.randomUUID()],
    ['pageId', page.id],
    ['content', page.content],
    ['title', page.title],
    ['summary', readSummary() ?? SQL_NULL],
    ['authorId', ctx.userId],
    ['createdAt', now],
  ])
  return toD1Statement(ctx, insertRevision.values(revisionValues).toSQL())
}
