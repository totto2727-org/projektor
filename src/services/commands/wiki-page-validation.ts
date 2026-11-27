import { and, eq, isNull } from 'drizzle-orm'
import { String, Predicate, Number } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { isWikiRevisionSpecified } from '#contracts/wiki-revision.ts'
import { drizzle, schema } from '#db'
import * as wikiData from '#services/wiki.ts'

import { assertProjectAccess } from './access.ts'
import { ConflictError, ForbiddenError, ValidationError, validationIssues } from './errors.ts'
import type { ServiceCtx } from './types.ts'
import { isIdShapedSlug, WIKI_MAX_NESTING_DEPTH } from './wiki-lookup.ts'
import type { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import { getLatestRevisionId, resolveBaseContent } from './wiki-page-write.ts'

export const requireWikiWrite = async function requireWikiWrite(
  ctx: ServiceCtx,
  projectId: string | null,
): Promise<void> {
  if (Predicate.isNullish(projectId)) {
    if (ctx.role === 'viewer') {
      throw new ForbiddenError('Insufficient permissions')
    }
    return
  }
  /*
   * PROJ-389/837: the guard confirms projectId belongs to this workspace BEFORE the
   * admin bypass, so an owner/admin can't write into another workspace's project.
   */
  await assertProjectAccess(ctx, projectId, 'edit', { notFoundMessage: 'Wiki page not found' })
}

export const slugify = function slugify(title: string): string {
  return title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')
}

/*
 * PROJ-487: "view" is the shell path segment the Worker's pretty-URL fallback serves
 * static assets from (/wiki/view/index.html) — a page slugged "view" would collide
 * with it and never resolve. "index" collides the same way: Static Assets' default
 * html_handling maps /wiki/index -> /wiki/index.html, so it never reaches the Worker
 * either. Both reserved outright rather than special-cased in routing.
 *
 * PROJ-491: "templates" collides the same way at the API layer — GET /api/wiki/templates
 * is the template-picker endpoint (routes/wiki.ts), registered before the /:slug
 * catch-all, so a page slugged "templates" would be shadowed by it and never load. The
 * seeded Templates parent page therefore uses "page-templates" (seedDefaultWikiTemplates
 * / migration 0047).
 *
 * PROJ-811: every other fixed first segment under /api/wiki (search, tree, trash, …) is
 * registered before the /:slug catch-all too, so a page slugged with any of them can
 * never load. test/wiki-reserved-slugs.test.ts walks the wiki router and fails if a new
 * fixed route isn't listed here; migration 0060 renamed any pages that already had one.
 */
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

/*
 * PROJ-812: a slug shaped like a page id would make id-or-slug lookups ambiguous.
 * Checked only when a slug is newly chosen (create, rename), never when an existing
 * slug is re-validated (undelete), so a page created before this rule still restores.
 */
export const assertSlugNotIdShaped = function assertSlugNotIdShaped(slug: string): void {
  if (isIdShapedSlug(slug)) {
    throw new ValidationError(
      validationIssues([`Slug '${slug}' looks like a page id and cannot be used`], {
        slug: ['Slug cannot look like a page id'],
      }),
    )
  }
}

/*
 * PROJ-483: wiki_pages(workspace_id, slug) is unique among LIVE pages — surface a
 * structured ConflictError instead of letting the constraint throw a raw D1 error.
 * PROJ-496: the underlying unique index is now PARTIAL (`WHERE deleted_at IS NULL`,
 * 0051_wiki_trash.sql) so a trashed page's slug is immediately available again — this
 * check mirrors that by only considering live rows.
 */
export const assertSlugAvailable = async function assertSlugAvailable(
  orm: ReturnType<typeof drizzle<typeof schema>>,
  workspaceId: string,
  slug: string,
  excludePageId?: string,
): Promise<void> {
  if (RESERVED_WIKI_SLUGS.has(slug)) {
    throw new ValidationError(validationIssues([`Slug '${slug}' is reserved and cannot be used`], {}))
  }
  const existing = await orm
    .select({ id: schema.wikiPages.id })
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.workspaceId, workspaceId),
        eq(schema.wikiPages.slug, slug),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .get()
  if (existing && existing.id !== excludePageId) {
    throw new ConflictError(`Slug '${slug}' is already in use`)
  }
}

const EMPTY_SUBTREE_HEIGHT = 0

/*
 * PROJ-820: the height (in extra levels) of the subtree rooted at `pageId` — 0 for a
 * leaf, 1 if it has children, etc. Computed with a single workspace-scoped recursive
 * CTE rather than a per-level walk, since a move can carry an arbitrarily deep subtree
 * with it and we only need the max depth, not the shape.
 */
const getSubtreeHeight = async function getSubtreeHeight(
  db: D1Database,
  pageId: string,
  workspaceId: string,
): Promise<number> {
  /*
   * PROJ-820 (post-review correction): a legacy row with a cyclic parent_id (pre-dating
   * validateParentDepth, or written directly against D1) would otherwise make this
   * recursive CTE never terminate — SQLite keeps joining back into the cycle forever.
   * The depth bound below caps recursion at one level past what validateParentDepth would
   * ever allow anyway, so a real (acyclic) subtree is never truncated, while a cycle stops
   * after WIKI_MAX_NESTING_DEPTH + 1 steps instead of hanging until statement timeout.
   */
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

/*
 * PROJ-820: the check must account for the new parent's depth PLUS the height of the
 * subtree being moved — a page with 3 levels of children moved under a level-3 parent
 * would otherwise land at 7 levels deep even though this function only ever "saw" the
 * single hop from parent to moved page.
 */
const validateParentDepth = async function validateParentDepth(
  ctx: ServiceCtx,
  parentId: string,
  forbidPageId?: string,
): Promise<void> {
  if (Predicate.isNotNullish(forbidPageId) && String.isNonEmpty(forbidPageId) && parentId === forbidPageId) {
    throw new ValidationError(validationIssues(['A page cannot be its own parent'], {}))
  }
  let cur = parentId
  const seen = new Set<string>([parentId])
  // oxlint-disable-next-line rules/no-for-loops -- Follow one parent chain until it ends, repeats, or violates the nesting limit.
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Use this parent ID for the next lookup and stop before querying the subtree if the ancestor check fails.
    const row = await ctx.db
      .prepare('SELECT parent_id FROM wiki_pages WHERE id = ? AND workspace_id = ?')
      .bind(cur, ctx.workspaceId)
      .first<{ parent_id: string | null }>()
    if (!isNonEmptyText(row?.parent_id)) {
      break
    }
    const pid = row.parent_id
    if (seen.has(pid)) {
      break
    }
    seen.add(pid)
    if (Predicate.isNotNullish(forbidPageId) && String.isNonEmpty(forbidPageId) && pid === forbidPageId) {
      throw new ValidationError(
        validationIssues(['Setting this parent would create a cycle in the page hierarchy'], {}),
      )
    }
    cur = pid
    if (seen.size >= WIKI_MAX_NESTING_DEPTH) {
      throw new ValidationError(
        validationIssues([`Maximum wiki nesting depth (${WIKI_MAX_NESTING_DEPTH}) exceeded`], {}),
      )
    }
  }
  /* The forbidPageId flag is only passed when moving an existing page (validateUpdatedPageParent) —
   * a brand-new page (validateNewPageParent) has no subtree yet, so height is 0. */
  const subtreeHeight =
    Predicate.isNotNullish(forbidPageId) && String.isNonEmpty(forbidPageId)
      ? await getSubtreeHeight(ctx.db, forbidPageId, ctx.workspaceId)
      : EMPTY_SUBTREE_HEIGHT
  if (seen.size + subtreeHeight > Number.decrement(WIKI_MAX_NESTING_DEPTH)) {
    throw new ValidationError(validationIssues([`Maximum wiki nesting depth (${WIKI_MAX_NESTING_DEPTH}) exceeded`], {}))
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
  const orm = drizzle(ctx.db, { schema })
  const parentPage = await orm
    .select({ id: schema.wikiPages.id, projectId: schema.wikiPages.projectId })
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.id, parentId),
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        // PROJ-496: a page can't be (re)parented under a trashed page.
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .get()
  if (!parentPage) {
    throw new ValidationError(validationIssues(['Parent page not found in this workspace'], {}))
  }
  if (!sameWikiProject(projectId, parentPage.projectId)) {
    throw new ValidationError(validationIssues(['Parent page must belong to the same project'], {}))
  }
  await validateParentDepth(ctx, parentId)
}
const validateUpdatedPageParent = async function validateUpdatedPageParent(
  ctx: ServiceCtx,
  parentId: string,
  page: Readonly<{ id: string; projectId: string | null }>,
): Promise<void> {
  const orm = drizzle(ctx.db, { schema })
  const parentPage = await orm
    .select({ id: schema.wikiPages.id, projectId: schema.wikiPages.projectId })
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.id, parentId),
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        // PROJ-496: a page can't be (re)parented under a trashed page.
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .get()
  if (!parentPage) {
    throw new ValidationError(validationIssues(['Parent page not found in this workspace'], {}))
  }
  if (!sameWikiProject(page.projectId, parentPage.projectId)) {
    throw new ValidationError(validationIssues(['Parent page must belong to the same project'], {}))
  }
  await validateParentDepth(ctx, parentId, page.id)
}

const { buildUnifiedDiff } = wikiData

/*
 * PROJ-484: optimistic locking. Omitting baseRevisionId keeps today's last-write-wins
 * behavior during the transition (deprecated — see mcp/wiki.ts docs). When supplied, it
 * must match the page's current latest revision id, or the write is rejected with a
 * structured conflict (current revision id + a unified diff) so the caller can rebase
 * and retry.
 */
const assertNoUpdateConflict = async function assertNoUpdateConflict(
  db: D1Database,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  baseRevisionId: string | null | undefined,
): Promise<void> {
  if (!isWikiRevisionSpecified(baseRevisionId)) {
    return
  }
  const currentRevisionId = await getLatestRevisionId(db, page.id)
  if (currentRevisionId !== baseRevisionId) {
    const baseContent = await resolveBaseContent(db, page, baseRevisionId)
    const diff = buildUnifiedDiff(baseContent, page.content)
    throw new ConflictError('Wiki page has been modified since baseRevisionId; rebase and retry', {
      currentRevisionId,
      diff,
    })
  }
}

export const authorizeWikiPageCreate = async function authorizeWikiPageCreate(
  ctx: ServiceCtx,
  {
    resolvedProjectId,
    parentId,
    projectId,
  }: { resolvedProjectId: string | null; parentId: string | null; projectId: string | undefined },
): Promise<void> {
  await requireWikiWrite(ctx, resolvedProjectId)
  if (Predicate.isNotNullish(parentId) && String.isNonEmpty(parentId)) {
    await validateNewPageParent(ctx, parentId, projectId)
  }
}

export const authorizeWikiPageUpdate = async function authorizeWikiPageUpdate(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  { baseRevisionId, parentId }: { baseRevisionId: string | null | undefined; parentId: string | null | undefined },
): Promise<{ now: number; orm: ReturnType<typeof drizzle<typeof schema>> }> {
  await requireWikiWrite(ctx, page.projectId)
  const now = currentEpochSeconds()
  const orm = drizzle(ctx.db, { schema })
  await assertNoUpdateConflict(ctx.db, page, baseRevisionId)
  if (Predicate.isNotNullish(parentId)) {
    await validateUpdatedPageParent(ctx, parentId, page)
  }
  return { now, orm }
}
