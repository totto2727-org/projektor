import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { String, Array, Iterable, Predicate, Number } from 'effect'
import { flattenError } from 'zod'

import { BackfillWikiLinksInputSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { safeDecodeURIComponent } from '#contracts/urls.ts'
import { drizzle, schema } from '#db'

import { isWorkspaceAdmin } from './access.ts'
import { ForbiddenError, ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

const SORT_BEFORE = -1
const SORT_AFTER = 1
const SORT_EQUAL = 0

const comparePageIds = (left: { id: string }, right: { id: string }): number => {
  if (left.id < right.id) {
    return SORT_BEFORE
  }
  return left.id > right.id ? SORT_AFTER : SORT_EQUAL
}
const MAX_TITLE_HEAL_ROUNDS = 20
const NO_TITLE_FOLDS_HEALED = 0

type Orm = ReturnType<typeof drizzle<typeof schema>>

/*
 * Mirrors apps/web/src/utils/markdown.ts's resolveWikilinks regex — same link syntax
 * rules, server-side.
 */
const WIKILINK_RE = /\[\[(?<title>[^\]|]+?)(?:\|[^\]]+?)?\]\]/gu
/*
 * Markdown link syntax `[label](url)` — used to catch same-workspace wiki URLs
 * (`/wiki/:slug`, `/wiki?slug=...`, or the relative `?slug=...` form markdown.ts emits
 * for already-resolved wikilinks).
 */
const MD_LINK_RE = /\[[^\]]*\]\((?<url>[^)\s]+)\)/gu

type ParsedLinkTarget = { kind: 'title'; title: string } | { kind: 'slug'; slug: string }

const extractWikiSlugFromUrl = function extractWikiSlugFromUrl(url: string): string | null {
  /*
   * Only relative, path-rooted URLs are treated as same-workspace links. An absolute
   * URL (http://, https://, //host/...) is never resolved here — we have no reliable
   * request origin at parse time to compare it against, so treating "strip whatever
   * origin is present" as "same workspace" would wrongly index links to other hosts
   * as same-workspace links (even a same-origin absolute URL is written as relative
   * by the app, so this doesn't lose any real link).
   */
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\//u.test(url)) {
    return null
  }
  const pathSlug = /^\/[wW][iI][kK][iI]\/(?<slug>[A-Za-z0-9-]+)\/?$/u.exec(url)?.groups?.slug
  const raw = pathSlug ?? /[?&]slug=(?<slug>[^&]+)/u.exec(url)?.groups?.slug
  if (Predicate.isNullish(raw) || String.isEmpty(raw)) {
    return null
  }
  /*
   * PROJ-510: a malformed percent-escape makes decodeURIComponent throw. This runs
   * mid-reindex, after the content write and the old wiki_links delete have already
   * committed, so an uncaught throw leaves the page's links wiped. An undecodable
   * URL is treated as "not a wiki link" rather than propagating.
   */
  return safeDecodeURIComponent(raw)
}

export const parseWikiLinkTargets = function parseWikiLinkTargets(content: string): ParsedLinkTarget[] {
  const targets: ParsedLinkTarget[] = []
  Iterable.forEach(content.matchAll(WIKILINK_RE), (match) => {
    const title = match.groups?.title.trim() ?? ''
    if (String.isNonEmpty(title)) {
      targets.push({ kind: 'title', title })
    }
  })
  Iterable.forEach(content.matchAll(MD_LINK_RE), (match) => {
    const slug = extractWikiSlugFromUrl(match.groups?.url.trim() ?? '')
    if (Predicate.isNotNullish(slug) && String.isNonEmpty(slug)) {
      targets.push({ kind: 'slug', slug })
    }
  })
  return targets
}

/*
 * PROJ-814/PROJ-818: the single place that decides whether a raw link target's text
 * matches a page's title. PROJ-818 will change this fold (e.g. Unicode-aware
 * normalization) — every title comparison in this file, both initial resolution and
 * lifecycle re-resolution below, routes through here so that ticket only has to touch
 * this one function.
 *
 * PROJ-818: NFC-normalise then lowercase in JS. SQLite's lower() only folds ASCII, so
 * titles are compared through the stored folds (wiki_pages.title_fold,
 * wiki_links.target_fold), which are always computed here — never with SQL lower().
 */
export const foldWikiTitle = function foldWikiTitle(value: string): string {
  return value.normalize('NFC').toLowerCase()
}

const HEAL_BATCH = 200

/**
 * PROJ-818: fill NULL title/target folds left by migration 0063 (it only backfills
 * ASCII-only values, which SQL lower() folds exactly). Bounded per call and a no-op
 * once a workspace is healed (partial indexes on `fold IS NULL` keep the check cheap).
 * Called before title resolution and by backfill_wiki_links.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @returns {Promise<number>} The number of page or link records repaired in this call.
 */
export const healTitleFolds = async function healTitleFolds(ctx: ServiceCtx): Promise<number> {
  const [pages, links] = await Promise.all([
    ctx.db
      .prepare('SELECT id, title AS t FROM wiki_pages WHERE workspace_id = ? AND title_fold IS NULL LIMIT ?')
      .bind(ctx.workspaceId, HEAL_BATCH)
      .all<{ id: string; t: string }>(),
    ctx.db
      .prepare('SELECT id, target_title AS t FROM wiki_links WHERE workspace_id = ? AND target_fold IS NULL LIMIT ?')
      .bind(ctx.workspaceId, HEAL_BATCH)
      .all<{ id: string; t: string }>(),
  ])
  const statements = [
    ...pages.results.map((result) =>
      ctx.db
        .prepare('UPDATE wiki_pages SET title_fold = ? WHERE id = ? AND workspace_id = ?')
        .bind(foldWikiTitle(result.t), result.id, ctx.workspaceId),
    ),
    ...links.results.map((result) =>
      ctx.db
        .prepare('UPDATE wiki_links SET target_fold = ? WHERE id = ? AND workspace_id = ?')
        .bind(foldWikiTitle(result.t), result.id, ctx.workspaceId),
    ),
  ]
  if (Array.isArrayNonEmpty(statements)) {
    await ctx.db.batch(statements)
  }
  return statements.length
}

// A JSON array keeps membership checks within D1's bind limit regardless of the number of link targets.
export const linkTargetSet = (values: Readonly<string[]>): SQL =>
  sql`(SELECT value FROM json_each(${JSON.stringify(values)}))`

// Live pages with equal folded titles resolve to the oldest page, breaking ties by ID.
const resolveTitleTargets = async function resolveTitleTargets(
  orm: Orm,
  workspaceId: string,
  titles: Readonly<string[]>,
): Promise<Map<string, string>> {
  const byLower = new Map<string, string>()
  if (Array.isReadonlyArrayEmpty(titles)) {
    return byLower
  }
  const lowered = [...new Set(titles.map((title) => foldWikiTitle(title)))]
  const wanted = new Set(lowered)
  const columns = {
    id: schema.wikiPages.id,
    title: schema.wikiPages.title,
    titleFold: schema.wikiPages.titleFold,
    createdAt: schema.wikiPages.createdAt,
  }
  const live = and(eq(schema.wikiPages.workspaceId, workspaceId), isNull(schema.wikiPages.deletedAt))
  const matching = inArray(schema.wikiPages.titleFold, linkTargetSet(lowered))
  const legacy = orm
    .select(columns)
    .from(schema.wikiPages)
    .where(and(live, isNull(schema.wikiPages.titleFold)))
  const rows = await orm.select(columns).from(schema.wikiPages).where(and(live, matching)).unionAll(legacy)
  // SQLite can only lowercase ASCII; compare unhealed legacy titles with the same JS fold used on write.
  const candidates = rows
    .filter((row) => Predicate.isNotNullish(row.titleFold) || wanted.has(foldWikiTitle(row.title)))
    .toSorted((left, right) => left.createdAt - right.createdAt || comparePageIds(left, right))
  /*
   * Duplicate titles: the oldest page wins (created_at, then id) — the same order the
   * set-based lifecycle statements use, so both paths agree.
   */
  Iterable.forEach(candidates, (row) => {
    const key = foldWikiTitle(row.title)
    if (!byLower.has(key)) {
      byLower.set(key, row.id)
    }
  })
  return byLower
}

// Resolve live slugs first, then join only the misses to their live redirect targets.
const resolveSlugTargets = async function resolveSlugTargets(
  orm: Orm,
  workspaceId: string,
  slugs: Readonly<string[]>,
): Promise<Map<string, { id: string; title: string }>> {
  const bySlug = new Map<string, { id: string; title: string }>()
  const unique = [...new Set(slugs)]
  if (Array.isArrayEmpty(unique)) {
    return bySlug
  }

  const directSlugs = linkTargetSet(unique)
  const direct = await orm
    .select({
      id: schema.wikiPages.id,
      title: schema.wikiPages.title,
      slug: schema.wikiPages.slug,
    })
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.workspaceId, workspaceId),
        inArray(schema.wikiPages.slug, directSlugs),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
  Iterable.forEach(direct, (row) => {
    bySlug.set(row.slug, { id: row.id, title: row.title })
  })

  // PROJ-483 redirects: an old slug still resolves to its page.
  const missing = unique.filter((slug) => !bySlug.has(slug))
  if (Array.isArrayEmpty(missing)) {
    return bySlug
  }
  const oldSlugs = linkTargetSet(missing)
  const redirects = await orm
    .select({ oldSlug: schema.wikiRedirects.oldSlug, id: schema.wikiPages.id, title: schema.wikiPages.title })
    .from(schema.wikiRedirects)
    .innerJoin(schema.wikiPages, eq(schema.wikiPages.id, schema.wikiRedirects.pageId))
    .where(
      and(
        eq(schema.wikiRedirects.workspaceId, workspaceId),
        eq(schema.wikiPages.workspaceId, workspaceId),
        inArray(schema.wikiRedirects.oldSlug, oldSlugs),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
  Iterable.forEach(redirects, (row) => {
    bySlug.set(row.oldSlug, { id: row.id, title: row.title })
  })
  return bySlug
}

interface ResolvedLink {
  targetPageId: string | null
  targetTitle: string
  targetText: string
  targetKind: 'title' | 'slug'
}

/*
 * Turns one page's parsed targets into its resolved wiki_links rows using ALREADY-FETCHED
 * title/slug lookup maps — no I/O. Split out from resolveLinkTargets so PROJ-815's
 * backfill can resolve every page in a chunk from ONE shared pair of maps (one
 * resolveTitleTargets + one resolveSlugTargets call for the whole chunk) instead of a
 * pair per page.
 */
const resolveTargetsFromMaps = function resolveTargetsFromMaps(
  targets: Readonly<ParsedLinkTarget[]>,
  titleMatches: ReadonlyMap<string, string>,
  slugMatches: ReadonlyMap<string, { id: string; title: string }>,
): ResolvedLink[] {
  /*
   * Dedupe by resolved page id (or the raw unresolved key) so a page linking to the
   * same target multiple times only gets one wiki_links row.
   */
  const resolved = new Map<string, ResolvedLink>()
  Iterable.forEach(targets, (target) => {
    if (target.kind === 'title') {
      const targetPageId = titleMatches.get(foldWikiTitle(target.title)) ?? null
      const key = targetPageId ?? `title:${foldWikiTitle(target.title)}`
      if (!resolved.has(key)) {
        resolved.set(key, {
          targetPageId,
          targetTitle: target.title,
          targetText: target.title,
          targetKind: 'title',
        })
      }
    } else {
      const page = slugMatches.get(target.slug)
      const key = page?.id ?? `slug:${target.slug.toLowerCase()}`
      if (!resolved.has(key)) {
        resolved.set(key, {
          targetPageId: page?.id ?? null,
          targetTitle: page?.title ?? target.slug,
          targetText: target.slug,
          targetKind: 'slug',
        })
      }
    }
  })
  return [...resolved.values()]
}

const resolveLinkTargets = async function resolveLinkTargets(
  orm: Orm,
  workspaceId: string,
  targets: Readonly<ParsedLinkTarget[]>,
): Promise<ResolvedLink[]> {
  const [titleMatches, slugMatches] = await Promise.all([
    resolveTitleTargets(
      orm,
      workspaceId,
      targets.filter((target) => target.kind === 'title').map((target) => target.title),
    ),
    resolveSlugTargets(
      orm,
      workspaceId,
      targets.filter((target) => target.kind === 'slug').map((target) => target.slug),
    ),
  ])
  return resolveTargetsFromMaps(targets, titleMatches, slugMatches)
}

/*
 * PROJ-815: resolves link targets for MANY pages' content with exactly one
 * resolveTitleTargets + one resolveSlugTargets call covering the union of every page's
 * targets — not one pair per page — then fans the shared maps back out per page in
 * memory. Query count for the whole batch stays flat as the page count grows.
 */
const resolveLinkTargetsForPages = async function resolveLinkTargetsForPages(
  orm: Orm,
  workspaceId: string,
  pages: Readonly<{ id: string; targets: Readonly<ParsedLinkTarget[]> }[]>,
): Promise<Map<string, ResolvedLink[]>> {
  const allTargets = pages.flatMap((page) => page.targets)
  const [titleMatches, slugMatches] = await Promise.all([
    resolveTitleTargets(
      orm,
      workspaceId,
      allTargets.filter((target) => target.kind === 'title').map((target) => target.title),
    ),
    resolveSlugTargets(
      orm,
      workspaceId,
      allTargets.filter((target) => target.kind === 'slug').map((target) => target.slug),
    ),
  ])
  const byPage = new Map<string, ResolvedLink[]>()
  Iterable.forEach(pages, (page) => {
    byPage.set(page.id, resolveTargetsFromMaps(page.targets, titleMatches, slugMatches))
  })
  return byPage
}

/*
 * D1 caps bound params at 100; each row binds 9 params (id, workspaceId, sourcePageId,
 * targetPageId, targetTitle, targetFold, targetText, targetKind, createdAt) — unlike
 * services/sql.ts#inChunks (calibrated for single-param-per-item IN-list queries, not
 * multi-column inserts).
 */
// 9 columns × 11 = 99 bound params (D1 cap: 100)
const LINK_INSERT_CHUNK_SIZE = 11

/*
 * The write half of buildWikiLinksReindexStatements, split out so PROJ-815's backfill can
 * build every page's statements from a resolution already computed for the whole chunk
 * (resolveLinkTargetsForPages) instead of re-resolving per page.
 */
const buildLinkWriteStatements = function buildLinkWriteStatements(
  ctx: ServiceCtx,
  sourcePageId: string,
  resolved: Readonly<ResolvedLink[]>,
): D1PreparedStatement[] {
  const now = currentEpochSeconds()
  const rows = resolved.map((link) => ({
    id: crypto.randomUUID(),
    workspaceId: ctx.workspaceId,
    sourcePageId,
    targetPageId: link.targetPageId,
    targetTitle: link.targetTitle,
    targetFold: foldWikiTitle(link.targetTitle),
    targetText: link.targetText,
    targetKind: link.targetKind,
    createdAt: now,
  }))

  const deleteStatement = ctx.db
    .prepare('DELETE FROM wiki_links WHERE source_page_id = ? AND workspace_id = ?')
    .bind(sourcePageId, ctx.workspaceId)
  const batchCount = Math.ceil(rows.length / LINK_INSERT_CHUNK_SIZE)
  const inserts = globalThis.Array.from({ length: batchCount }, (_entry, batchIndex): D1PreparedStatement => {
    const offset = batchIndex * LINK_INSERT_CHUNK_SIZE
    const chunk = rows.slice(offset, offset + LINK_INSERT_CHUNK_SIZE)
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')
    const params = chunk.flatMap((row) => [
      row.id,
      row.workspaceId,
      row.sourcePageId,
      row.targetPageId,
      row.targetTitle,
      row.targetFold,
      row.targetText,
      row.targetKind,
      row.createdAt,
    ])
    return ctx.db
      .prepare(
        `INSERT INTO wiki_links (id, workspace_id, source_page_id, target_page_id, target_title,
						target_fold, target_text, target_kind, created_at) VALUES ${placeholders}`,
      )
      .bind(...params)
  })
  return [deleteStatement, ...inserts]
}

/**
 * Builds (without executing) the DELETE + chunked re-INSERT statements that recompute a
 * page's outgoing wiki_links rows from its current content — the write half of
 * reindexWikiLinks, split out so services/wiki.ts can fold these statements into the same
 * db.batch() as the page's content write, revision insert, and FTS reindex (PROJ-511).
 * All resolution (parsing + the resolveLinkTargets reads) happens BEFORE this returns, so
 * by the time these statements exist there is nothing left to throw between them and the
 * delete — the whole write becomes one atomic D1 batch when passed to ctx.db.batch().
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {Orm} orm The Drizzle connection for resolving links.
 * @param {string} sourcePageId The ID of the page whose links are being indexed.
 * @param {string} content The source page's Markdown content.
 * @returns {Promise<D1PreparedStatement[]>} The bound delete and insertion statements in execution order.
 */
export const buildWikiLinksReindexStatements = async function buildWikiLinksReindexStatements(
  ctx: ServiceCtx,
  orm: Orm,
  sourcePageId: string,
  content: string,
): Promise<D1PreparedStatement[]> {
  const targets = parseWikiLinkTargets(content)
  // PROJ-818: title matching reads the stored folds — heal any NULLs first.
  await healTitleFolds(ctx)
  const resolved = Array.isArrayNonEmpty(targets) ? await resolveLinkTargets(orm, ctx.workspaceId, targets) : []
  return buildLinkWriteStatements(ctx, sourcePageId, resolved)
}

/**
 * Recompute a page's outgoing wiki_links rows from its current content: delete-then-
 * reinsert, mirroring services/wiki.ts's reindexWikiFts. Call after every content write
 * (create or update) — never partially, since a stale row would misreport backlinks.
 *
 * Runs the statements from buildWikiLinksReindexStatements as their own atomic db.batch —
 * used by callers (e.g. backfillWikiLinks) that don't fold link reindexing into a larger
 * page-write batch themselves. services/wiki.ts's createWikiPage/updateWikiPage/
 * patchWikiPage call buildWikiLinksReindexStatements directly instead, to include these
 * statements in the same batch as the content write/revision/FTS reindex (PROJ-511).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {Orm} orm The Drizzle connection for resolving links.
 * @param {string} sourcePageId The ID of the page whose links are being indexed.
 * @param {string} content The source page's Markdown content.
 */
export const reindexWikiLinks = async function reindexWikiLinks(
  ctx: ServiceCtx,
  orm: Orm,
  sourcePageId: string,
  content: string,
): Promise<void> {
  const statements = await buildWikiLinksReindexStatements(ctx, orm, sourcePageId, content)
  await ctx.db.batch(statements)
}

export interface BackfillWikiLinksCursor {
  updatedAt: number
  id: string
}

export interface BackfillWikiLinksResult {
  processed: number
  nextCursor: BackfillWikiLinksCursor | null
  /** @deprecated use `processed` — kept for existing callers during the PROJ-815 rollout. */
  pagesProcessed: number
}

type BackfillWikiPage = Pick<typeof schema.wikiPages.$inferSelect, 'id' | 'content' | 'updatedAt'>

const backfillPageConditions = function backfillPageConditions(
  workspaceId: string,
  updatedSince: number | undefined,
  cursor: BackfillWikiLinksCursor | null | undefined,
): SQL[] {
  const conditions: SQL[] = [
    eq(schema.wikiPages.workspaceId, workspaceId),
    // PROJ-815: trashed pages are skipped.
    isNull(schema.wikiPages.deletedAt),
  ]
  if (Predicate.isNotNullish(updatedSince)) {
    conditions.push(sql`${schema.wikiPages.updatedAt} >= ${updatedSince}`)
  }
  if (cursor) {
    /*
     * Resume strictly after the (updatedAt, id) pair the previous call stopped at —
     * matches the ORDER BY below, so no page is skipped or repeated across calls.
     */
    conditions.push(
      sql`(${schema.wikiPages.updatedAt} > ${cursor.updatedAt}
				OR (${schema.wikiPages.updatedAt} = ${cursor.updatedAt} AND ${schema.wikiPages.id} > ${cursor.id}))`,
    )
  }
  return conditions
}

const reindexBackfillPages = async function reindexBackfillPages(
  ctx: ServiceCtx,
  orm: Orm,
  pages: Readonly<BackfillWikiPage[]>,
): Promise<void> {
  const parsedPages = pages.map((page) => ({ id: page.id, targets: parseWikiLinkTargets(page.content) }))
  const resolvedByPage = await resolveLinkTargetsForPages(orm, ctx.workspaceId, parsedPages)
  const statements: D1PreparedStatement[] = []
  Iterable.forEach(parsedPages, (page) => {
    statements.push(...buildLinkWriteStatements(ctx, page.id, resolvedByPage.get(page.id) ?? []))
  })
  /*
   * One batch for the whole chunk — each individual statement already respects D1's
   * per-statement bound-param cap (buildLinkWriteStatements/LINK_INSERT_CHUNK_SIZE), and
   * db.batch() itself has no such cap, only a single round trip.
   */
  if (Array.isArrayNonEmpty(statements)) {
    await ctx.db.batch(statements)
  }
}

/**
 * Recompute wiki_links for existing pages in the workspace, one page-budget-sized chunk
 * per call. D1 migrations are pure SQL and can't run this parsing logic, so it's exposed
 * as an idempotent (delete-then-reinsert per page, safe to re-run), owner/admin-gated
 * action instead — see mcp/wiki.ts's backfill_wiki_links tool / routes/wiki.ts's REST
 * equivalent.
 *
 * PROJ-815:
 *  - Trashed pages (deleted_at IS NOT NULL) are skipped — trash's links aren't a
 *    maintenance concern (mirrors listBrokenWikiLinks' rationale).
 *  - Reads and writes are batched across the WHOLE page chunk: one page-select query, one
 *    shared resolveTitleTargets + one shared resolveSlugTargets call for every page's
 *    targets combined (resolveLinkTargetsForPages — PROJ-858's batching, extended from
 *    one page to many), and one ctx.db.batch() carrying every page's DELETE+INSERT
 *    statements. Query count stays flat as the page count grows within a chunk, instead
 *    of growing with it.
 *  - `cursor` (a page id/updated_at pair) and `pageBudget` make this incremental and
 *    resumable: callers loop, passing back `nextCursor`, until it comes back null.
 *  - `updatedSince` limits the scope to pages touched at/after that time.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} [input] The cursor, page budget and optional update-time filter.
 * @returns {Promise<BackfillWikiLinksResult>} The processed page count and next cursor, when available.
 */
export const backfillWikiLinks = async function backfillWikiLinks(
  ctx: ServiceCtx,
  input?: unknown,
): Promise<BackfillWikiLinksResult> {
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
  const parsed = BackfillWikiLinksInputSchema.safeParse(input ?? {})
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { cursor, pageBudget, updatedSince } = parsed.data
  // PROJ-818: drain unhealed folds (bounded) so this backfill resolves against them.
  let healRounds = 0
  // oxlint-disable-next-line eslint/no-await-in-loop -- Each repair result determines whether another round is needed, up to twenty rounds.
  while (healRounds < MAX_TITLE_HEAL_ROUNDS && (await healTitleFolds(ctx)) > NO_TITLE_FOLDS_HEALED) {
    healRounds = Number.increment(healRounds)
  }

  const orm = drizzle(ctx.db, { schema })
  const conditions = backfillPageConditions(ctx.workspaceId, updatedSince, cursor)

  const pages = await orm
    .select({
      id: schema.wikiPages.id,
      content: schema.wikiPages.content,
      updatedAt: schema.wikiPages.updatedAt,
    })
    .from(schema.wikiPages)
    .where(and(...conditions))
    .orderBy(asc(schema.wikiPages.updatedAt), asc(schema.wikiPages.id))
    .limit(pageBudget)

  if (!Array.isArrayNonEmpty(pages)) {
    return { processed: 0, nextCursor: null, pagesProcessed: 0 }
  }

  await reindexBackfillPages(ctx, orm, pages)

  const last = Array.lastNonEmpty(pages)
  // A short page (fewer rows than requested) means we've reached the end of the scope.
  const nextCursor = pages.length < pageBudget ? null : { updatedAt: last.updatedAt, id: last.id }
  return fieldsInOrder([
    ['processed', pages.length],
    ['nextCursor', nextCursor],
    ['pagesProcessed', pages.length],
  ])
}
