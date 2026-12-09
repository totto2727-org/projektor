import { Array, Effect, Iterable, Number, Predicate, Schema } from 'effect'

import { decodeOptionalEffectWith } from '#contracts/inputs/common.ts'
import { BackfillWikiLinksInputSchema } from '#contracts/inputs/wiki.ts'
import { d1Commands } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import { isWorkspaceAdmin } from './access.ts'
import { ForbiddenError } from './errors.ts'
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
  parseWikiLinkTargets,
} from './wiki-link-targets.ts'

const NO_HEAL_ROUNDS_REMAINING = 0
const MAX_TITLE_HEAL_ROUNDS = 20
const NO_TITLE_FOLDS_HEALED = 0

export interface BackfillWikiLinksCursor {
  updatedAt: number
  id: string
}

export interface BackfillWikiLinksResult {
  processed: number
  nextCursor?: BackfillWikiLinksCursor
}

interface BackfillWikiPage {
  id: string
  content: string
  updatedAt: number
}

const buildBackfillPagesQuery = (
  workspaceId: string,
  options: Readonly<{ updatedSince?: number; cursor?: BackfillWikiLinksCursor; pageBudget: number }>,
): SqlPredicate => {
  const clauses = ['workspace_id = ?', 'deleted_at IS NULL']
  const params: unknown[] = [workspaceId]
  if (Predicate.isNotNullish(options.updatedSince)) {
    clauses.push('updated_at >= ?')
    params.push(options.updatedSince)
  }
  if (options.cursor) {
    clauses.push('(updated_at > ? OR (updated_at = ? AND id > ?))')
    params.push(options.cursor.updatedAt, options.cursor.updatedAt, options.cursor.id)
  }
  params.push(options.pageBudget)
  return {
    params,
    sql: `SELECT id, content, updated_at AS updatedAt
      FROM wiki_pages
      WHERE ${clauses.join(' AND ')}
      ORDER BY updated_at ASC, id ASC
      LIMIT ?`,
  }
}

const reindexBackfillPages = async function reindexBackfillPages(
  ctx: ServiceCtx,
  pages: BackfillWikiPage[],
): Promise<void> {
  const parsedPages = pages.map((page) => ({ id: page.id, targets: parseWikiLinkTargets(page.content) }))
  const resolvedByPage = await resolveLinkTargetsForPages(ctx.db, ctx.workspaceId, parsedPages)
  const statements: D1PreparedStatement[] = []
  Iterable.forEach(parsedPages, (page) => {
    statements.push(...buildLinkWriteStatements(ctx, page.id, resolvedByPage.get(page.id) ?? []))
  })
  if (Array.isArrayNonEmpty(statements)) {
    await ctx.db.batch(statements)
  }
}

const healPendingTitleFolds = async function healPendingTitleFolds(ctx: ServiceCtx, remaining: number): Promise<void> {
  if (remaining > NO_HEAL_ROUNDS_REMAINING && (await healTitleFolds(ctx)) > NO_TITLE_FOLDS_HEALED) {
    await healPendingTitleFolds(ctx, Number.decrement(remaining))
  }
}

const decodeBackfillWikiLinks = Schema.decodeUnknownResult(BackfillWikiLinksInputSchema)

export const backfillWikiLinks = Effect.fn('backfillWikiLinks')(function* (
  ctx: ServiceCtx,
  input?: unknown,
): Effect.fn.Return<BackfillWikiLinksResult, unknown> {
  if (!isWorkspaceAdmin(ctx.role)) {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
  const { cursor, pageBudget, updatedSince } = yield* decodeOptionalEffectWith(decodeBackfillWikiLinks, input)
  yield* Effect.promise(async () => healPendingTitleFolds(ctx, MAX_TITLE_HEAL_ROUNDS))

  const pages = yield* d1Commands(ctx.db).runDynamicAll<BackfillWikiPage>(
    buildBackfillPagesQuery(ctx.workspaceId, { cursor, pageBudget, updatedSince }),
  )

  const hasPages = Array.isArrayNonEmpty(pages)
  if (hasPages) {
    yield* Effect.promise(async () => reindexBackfillPages(ctx, pages))
  }

  const processed = pages.length
  const last = hasPages ? Array.lastNonEmpty(pages) : undefined
  return Predicate.isNotNullish(last) && processed >= pageBudget
    ? { processed, nextCursor: { updatedAt: last.updatedAt, id: last.id } }
    : { processed }
})
