import { Effect, Number, Predicate, String, identity } from 'effect'

import type { PageRevision, ParentMove } from '#contracts/inputs/wiki.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

import { assertProjectAccess } from './access.ts'
import { ConflictError, ForbiddenError, ValidationError, validationIssues } from './errors.ts'
import findLiveWikiPageIdBySlugQuery from './sql/find-live-wiki-page-id-by-slug.sql'
import findLiveWikiParentQuery from './sql/find-live-wiki-parent.sql'
import type { ServiceCtx } from './types.ts'
import { isIdShapedSlug, WIKI_MAX_NESTING_DEPTH } from './wiki-lookup.ts'
import type { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import { assertNoUpdateConflict } from './wiki-page-revision-check.ts'

export const requireWikiWrite = Effect.fn('requireWikiWrite')(function* (
  ctx: ServiceCtx,
  projectId: string | null | undefined,
) {
  if (Predicate.isNullish(projectId)) {
    if (ctx.role === 'viewer') {
      yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
    }
    return
  }
  yield* assertProjectAccess(ctx, projectId, { mode: 'edit', notFoundMessage: 'Wiki page not found' })
})

export const slugify = function slugify(title: string): string {
  return title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')
}

export const RESERVED_WIKI_SLUGS: ReadonlySet<string> = new Set([
  'view',
  'index',
  'templates',
  'tree',
  'search',
  'broken-links',
  'stale-pages',
  'backfill-links',
  'watches',
  'notifications',
  'trash',
  'purge-trash',
  'changes',
  'export',
])

export const assertSlugNotIdShaped = function assertSlugNotIdShaped(
  slug: string,
): Effect.Effect<void, ValidationError> {
  if (isIdShapedSlug(slug)) {
    return Effect.fail(
      new ValidationError(
        validationIssues([`Slug '${slug}' looks like a page id and cannot be used`], {
          slug: ['Slug cannot look like a page id'],
        }),
      ),
    )
  }
  return Effect.void
}

export const assertSlugAvailable = async function assertSlugAvailable(
  db: D1Database,
  workspaceId: string,
  { slug, excludePageId }: { slug: string; excludePageId?: string },
): Promise<void> {
  if (RESERVED_WIKI_SLUGS.has(slug)) {
    throw new ValidationError(validationIssues([`Slug '${slug}' is reserved and cannot be used`]))
  }
  const existing = await findLiveWikiPageIdBySlugQuery.run(db, { slug, workspaceId })
  if (existing && existing.id !== excludePageId) {
    throw new ConflictError(`Slug '${slug}' is already in use`)
  }
}

const EMPTY_SUBTREE_HEIGHT = 0

const getSubtreeHeight = async function getSubtreeHeight(
  db: D1Database,
  pageId: string,
  workspaceId: string,
): Promise<number> {
  const row = await db
    .prepare(
      `WITH RECURSIVE subtree(id, depth) AS (
				SELECT id, 0 FROM wiki_pages WHERE id = ?1 AND workspace_id = ?2
				UNION ALL
				SELECT wp.id, subtree.depth + 1
				FROM wiki_pages wp
				JOIN subtree ON wp.parent_id = subtree.id
				WHERE wp.workspace_id = ?2 AND subtree.depth < ?3
			)
			SELECT MAX(depth) AS maxDepth FROM subtree`,
    )
    .bind(pageId, workspaceId, Number.increment(WIKI_MAX_NESTING_DEPTH))
    .first<{ maxDepth: number | null }>()
  return row?.maxDepth ?? EMPTY_SUBTREE_HEIGHT
}

const validateParentDepth = async function validateParentDepth(
  ctx: ServiceCtx,
  parentId: string,
  forbidPageId?: string,
): Promise<void> {
  if (Predicate.isNotNullish(forbidPageId) && String.isNonEmpty(forbidPageId) && parentId === forbidPageId) {
    throw new ValidationError(validationIssues(['A page cannot be its own parent']))
  }
  const seen = new Set<string>([parentId])
  const visitParent = async (ancestorId: string): Promise<void> => {
    const row = await ctx.db
      .prepare('SELECT parent_id FROM wiki_pages WHERE id = ? AND workspace_id = ?')
      .bind(ancestorId, ctx.workspaceId)
      .first<{ parent_id: string | null }>()
    if (!Predicate.isString(row?.parent_id) || String.isEmpty(row.parent_id)) {
      return
    }
    const pid = row.parent_id
    if (seen.has(pid)) {
      return
    }
    seen.add(pid)
    if (Predicate.isNotNullish(forbidPageId) && String.isNonEmpty(forbidPageId) && pid === forbidPageId) {
      throw new ValidationError(validationIssues(['Setting this parent would create a cycle in the page hierarchy']))
    }
    if (seen.size >= WIKI_MAX_NESTING_DEPTH) {
      throw new ValidationError(validationIssues([`Maximum wiki nesting depth (${WIKI_MAX_NESTING_DEPTH}) exceeded`]))
    }
    await visitParent(pid)
  }
  await visitParent(parentId)
  const subtreeHeight =
    Predicate.isNotNullish(forbidPageId) && String.isNonEmpty(forbidPageId)
      ? await getSubtreeHeight(ctx.db, forbidPageId, ctx.workspaceId)
      : EMPTY_SUBTREE_HEIGHT
  if (seen.size + subtreeHeight > Number.decrement(WIKI_MAX_NESTING_DEPTH)) {
    throw new ValidationError(validationIssues([`Maximum wiki nesting depth (${WIKI_MAX_NESTING_DEPTH}) exceeded`]))
  }
}

const sameWikiProject = function sameWikiProject(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  return left === right || (Predicate.isNullish(left) && Predicate.isNullish(right))
}

const validateNewPageParent = async function validateNewPageParent(
  ctx: ServiceCtx,
  parentId: string,
  projectId: string | null | undefined,
): Promise<void> {
  const parentPage = await findLiveWikiParentQuery.run(ctx.db, { id: parentId, workspaceId: ctx.workspaceId })
  if (!parentPage) {
    throw new ValidationError(validationIssues(['Parent page not found in this workspace']))
  }
  if (!sameWikiProject(projectId, parentPage.projectId)) {
    throw new ValidationError(validationIssues(['Parent page must belong to the same project']))
  }
  await validateParentDepth(ctx, parentId)
}

const validateUpdatedPageParent = async function validateUpdatedPageParent(
  ctx: ServiceCtx,
  parentId: string,
  page: Readonly<{ id: string; projectId: string | null }>,
): Promise<void> {
  const parentPage = await findLiveWikiParentQuery.run(ctx.db, { id: parentId, workspaceId: ctx.workspaceId })
  if (!parentPage) {
    throw new ValidationError(validationIssues(['Parent page not found in this workspace']))
  }
  if (!sameWikiProject(page.projectId, parentPage.projectId)) {
    throw new ValidationError(validationIssues(['Parent page must belong to the same project']))
  }
  await validateParentDepth(ctx, parentId, page.id)
}

export const authorizeWikiPageCreate = Effect.fn('authorizeWikiPageCreate')(function* (
  ctx: ServiceCtx,
  { parentId, projectId }: { parentId: string | undefined; projectId: string | undefined },
): Effect.fn.Return<void, unknown> {
  yield* requireWikiWrite(ctx, projectId)
  if (Predicate.isNotNullish(parentId) && String.isNonEmpty(parentId)) {
    yield* Effect.tryPromise({ catch: identity, try: async () => validateNewPageParent(ctx, parentId, projectId) })
  }
})

export const authorizeWikiPageUpdate = Effect.fn('authorizeWikiPageUpdate')(function* (
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  { baseRevision, parent }: { baseRevision?: PageRevision; parent?: ParentMove },
): Effect.fn.Return<{ now: number }, unknown> {
  yield* requireWikiWrite(ctx, page.projectId)
  const now = currentEpochSeconds()
  yield* Effect.tryPromise({ catch: identity, try: async () => assertNoUpdateConflict(ctx.db, page, baseRevision) })
  if (parent?.kind === 'page') {
    yield* Effect.tryPromise({
      catch: identity,
      try: async () => validateUpdatedPageParent(ctx, parent.parentId, page),
    })
  }
  return { now }
})
