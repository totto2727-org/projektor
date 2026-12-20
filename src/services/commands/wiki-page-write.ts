import { Data, Effect, Predicate } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'
import type { ParentMove } from '#contracts/inputs/wiki.ts'
import { SQLITE_FALSE, SQLITE_TRUE } from '#db'
import { SQL_NULL, buildUpdateSet, sqlNullable } from '#db/reylo.ts'

import { ConflictError, ValidationError, validationIssues } from './errors.ts'
import type { ServiceCtx } from './types.ts'
import type { WikiFrontmatterMeta } from './wiki-frontmatter.ts'
import { foldWikiTitle } from './wiki-links.ts'

export const wikiWriteUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

const STALE_WRITE_PATTERN = new RegExp(
  `${asciiCaseInsensitiveSource('malformed JSON')}|${asciiCaseInsensitiveSource('__projektor_stale_wiki_write__')}`,
  'u',
)

export const buildWikiPageUpdateStatement = function buildWikiPageUpdateStatement(
  db: D1Database,
  pageId: string,
  fields: Readonly<{
    now: number
    updatedById: string
    title?: string
    content?: string
    parent?: ParentMove
    slug?: string
    meta?: WikiFrontmatterMeta
  }>,
): D1PreparedStatement {
  const entries: [string, unknown][] = [
    ['updated_at', fields.now],
    ['updated_by_id', fields.updatedById],
  ]
  if (Predicate.isNotNullish(fields.title)) {
    entries.push(['title', fields.title], ['title_fold', foldWikiTitle(fields.title)])
  }
  if (Predicate.isNotNullish(fields.content)) {
    entries.push(['content', fields.content])
  }
  if (Predicate.isNotNullish(fields.parent)) {
    entries.push(['parent_id', fields.parent.kind === 'root' ? SQL_NULL : fields.parent.parentId])
  }
  if (Predicate.isNotNullish(fields.slug)) {
    entries.push(['slug', fields.slug])
  }
  if (Predicate.isNotNullish(fields.meta)) {
    entries.push(
      ['type', fields.meta.type ?? SQL_NULL],
      ['tags', JSON.stringify(fields.meta.tags)],
      ['status', fields.meta.status ?? SQL_NULL],
      ['verified_at', fields.meta.verifiedAt ?? SQL_NULL],
      ['verified_by', fields.meta.verifiedBy ?? SQL_NULL],
      ['owners', JSON.stringify(fields.meta.owners)],
      ['verify_interval', fields.meta.verifyInterval ?? SQL_NULL],
      ['is_template', fields.meta.isTemplate ? SQLITE_TRUE : SQLITE_FALSE],
    )
  }
  const setClause = buildUpdateSet(entries)
  const setSql = setClause ? `${setClause.sql}, version = version + 1` : 'version = version + 1'
  const params = setClause ? [...setClause.params, pageId] : [pageId]
  return db.prepare(`UPDATE wiki_pages SET ${setSql} WHERE id = ?`).bind(...params)
}

export const buildWikiPageUpdateDiff = function buildWikiPageUpdateDiff({
  title,
  content,
}: Readonly<{
  title?: string
  content?: string
}>): Record<string, unknown> | undefined {
  const contentChanged = Predicate.isNotNullish(content) ? true : undefined
  return Predicate.isNotNullish(title) || contentChanged ? { title, contentChanged } : undefined
}

const STALE_WRITE_MARKER = '__projektor_stale_wiki_write__'

export type GuardedPage = Readonly<{ id: string; content: string; version: number }>

export class StaleWikiWriteError extends Data.TaggedError('StaleWikiWriteError') {}

export const getLatestRevisionId = async function getLatestRevisionId(
  db: D1Database,
  pageId: string,
): Promise<string | undefined> {
  const row = await db
    .prepare('SELECT id FROM wiki_revisions WHERE page_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .bind(pageId)
    .first<{ id: string }>()
  return row?.id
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
  statements: D1PreparedStatement[],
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

export const staleConflict = function staleConflict(currentRevisionId: string | undefined): ConflictError {
  return new ConflictError('Wiki page was modified by another write; re-read and retry', { currentRevisionId })
}

export const resolveBaseContent = async function resolveBaseContent(
  db: D1Database,
  page: GuardedPage,
  baseRevisionId?: string,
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
    throw new ValidationError(validationIssues(['baseRevisionId does not belong to this page']))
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

export const assertRevisionBelongsToPage = async function assertRevisionBelongsToPage(
  db: D1Database,
  pageId: string,
  baseRevisionId: string | undefined,
): Promise<void> {
  if (Predicate.isNullish(baseRevisionId)) {
    return
  }
  const baseRow = await db
    .prepare('SELECT id FROM wiki_revisions WHERE id = ? AND page_id = ?')
    .bind(baseRevisionId, pageId)
    .first<{ id: string }>()
  if (!baseRow) {
    throw new ValidationError(validationIssues(['baseRevisionId does not belong to this page']))
  }
}

export const buildWikiRevisionStatement = Effect.fn('buildWikiRevisionStatement')(function* (
  ctx: ServiceCtx,
  {
    now,
    page,
    readSummary,
  }: Readonly<{
    now: number
    page: Readonly<{ id: string; content: string; title: string }>
    readSummary: () => string | undefined
  }>,
): Effect.fn.Return<D1PreparedStatement, unknown, SecureRandom.SecureRandom> {
  return ctx.db
    .prepare(
      'INSERT INTO wiki_revisions (id, page_id, content, title, summary, author_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(yield* wikiWriteUuid, page.id, page.content, page.title, sqlNullable(readSummary()), ctx.userId, now)
})
