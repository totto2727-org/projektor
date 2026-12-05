import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { Array, Iterable, Predicate, Number } from 'effect'
import { flattenError } from 'zod'

import { BackfillWikiLinksInputSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { drizzle, schema } from '#db'

import { isWorkspaceAdmin } from './access.ts'
import { ForbiddenError, ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'
import {
  buildLinkWriteStatements,
  healTitleFolds,
  parseWikiLinkTargets,
  resolveLinkTargetsForPages,
} from './wiki-link-targets.ts'

export {
  buildWikiLinksReindexStatements,
  foldWikiTitle,
  healTitleFolds,
  linkTargetSet,
  parseWikiLinkTargets,
  reindexWikiLinks,
} from './wiki-link-targets.ts'

const NO_HEAL_ROUNDS_REMAINING = 0
const MAX_TITLE_HEAL_ROUNDS = 20
const NO_TITLE_FOLDS_HEALED = 0

type Orm = ReturnType<typeof drizzle<typeof schema>>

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
  cursor: BackfillWikiLinksCursor | undefined,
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

const healPendingTitleFolds = async function healPendingTitleFolds(ctx: ServiceCtx, remaining: number): Promise<void> {
  if (remaining > NO_HEAL_ROUNDS_REMAINING && (await healTitleFolds(ctx)) > NO_TITLE_FOLDS_HEALED) {
    await healPendingTitleFolds(ctx, Number.decrement(remaining))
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
  await healPendingTitleFolds(ctx, MAX_TITLE_HEAL_ROUNDS)

  const orm = drizzle(ctx.db, { schema })
  const conditions = backfillPageConditions(ctx.workspaceId, updatedSince, cursor ?? undefined)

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

  const hasPages = Array.isArrayNonEmpty(pages)
  if (hasPages) {
    await reindexBackfillPages(ctx, orm, pages)
  }

  const processed = pages.length
  const last = hasPages ? Array.lastNonEmpty(pages) : undefined
  // A short page (fewer rows than requested) means we've reached the end of the scope.
  return fieldsInOrder([
    ['processed', processed],
    // oxlint-disable-next-line unicorn/no-null -- Wiki link backfill clients stop when the response cursor is null.
    ['nextCursor', last && processed >= pageBudget ? { updatedAt: last.updatedAt, id: last.id } : null],
    ['pagesProcessed', processed],
  ])
}
