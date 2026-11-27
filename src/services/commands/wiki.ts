import { and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { SelectResultFields } from 'drizzle-orm/query-builders/select.types'
import { String, Array, Iterable, Predicate, Effect, Number, Option } from 'effect'
import { flattenError } from 'zod'

import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'
import { IdSchema } from '#contracts/inputs/common.ts'
import {
  CreatePageSchema,
  DeleteWikiPageOptionsSchema,
  ListPagesInputSchema,
  ListStaleWikiPagesInputSchema,
  ListWikiTemplatesInputSchema,
  ListWikiTrashInputSchema,
  PatchWikiPageInputSchema,
  SearchWikiInputSchema,
  SlugSchema,
  UpdatePageSchema,
  WikiRevisionDiffInputSchema,
  WikiTreeInputSchema,
} from '#contracts/inputs/wiki.ts'
import type { PatchWikiPageInput } from '#contracts/inputs/wiki.ts'
import { hasMultipleItems, hasSingleItem } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath, withWikiPageUrl } from '#contracts/urls.ts'
import { isWikiRevisionSpecified } from '#contracts/wiki-revision.ts'
import { SQL_NULL, drizzle, schema } from '#db'
import { isUniqueConstraintError } from '#services/errors.ts'
import * as wikiData from '#services/wiki.ts'

import {
  assertProjectAccess,
  effectiveProjectRole,
  hasProjectAccess,
  isWorkspaceAdmin,
  visibleProjectPredicate,
  visibleProjectSqlFragment,
} from './access.ts'
import { recordActivity } from './activity.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { deleteR2Keys } from './r2-delete.ts'
import { inChunks, prepareQuery, sanitizeFtsQuery, selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { deleteWikiDraftsForPages } from './wiki-drafts.ts'
import { computeFreshness } from './wiki-freshness.ts'
import type { ComputeFreshnessInput, WikiFreshness } from './wiki-freshness.ts'
import {
  parseWikiFrontmatter,
  setWikiFrontmatterFields,
  stampWikiFrontmatterVerification,
  stripTemplateFlag,
} from './wiki-frontmatter.ts'
import type { WikiFrontmatterMeta } from './wiki-frontmatter.ts'
import {
  backlinksForResolvedPage,
  buildResolveIncomingLinksStatement,
  buildUnresolveStaleIncomingLinksStatement,
  buildWikiLinksReindexStatements,
  countBacklinkSources,
  deleteWikiLinksForPages,
  foldWikiTitle,
  healTitleFolds,
  repointIncomingLinks,
} from './wiki-links.ts'
import type { WikiBacklink } from './wiki-links.ts'
import { idFirst, idOrSlugMatch, isIdShapedSlug, WIKI_MAX_NESTING_DEPTH } from './wiki-lookup.ts'
import { deleteWikiWatchersForPages, notifyCascadeDescendantWatchers, notifyWikiWatchers } from './wiki-watchers.ts'

const STALE_WRITE_PATTERN = new RegExp(
  `${asciiCaseInsensitiveSource('malformed JSON')}|${asciiCaseInsensitiveSource('__projektor_stale_wiki_write__')}`,
  'u',
)

interface TreeNode {
  id: string
  slug: string
  title: string
  url: string
  type: string | null
  children: TreeNode[]
}

/*
 * PROJ-311: a wiki page is either workspace-level (projectId null — every member
 * sees it) or project-scoped (visible only when the project is granted). Writes to
 * a project-scoped page need a member/admin grant; deletes need admin.
 */
const assertWikiPageVisible = async function assertWikiPageVisible(
  ctx: ServiceCtx,
  projectId: string | null,
): Promise<void> {
  if (Predicate.isNullish(projectId)) {
    return
  }
  // The projectId value comes from a wiki_pages row already loaded under ctx.workspaceId.
  await assertProjectAccess(ctx, projectId, 'read', {
    notFoundMessage: 'Wiki page not found',
    projectLoadedFromWorkspaceRow: true,
  })
}

const requireWikiWrite = async function requireWikiWrite(ctx: ServiceCtx, projectId: string | null): Promise<void> {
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

const slugify = function slugify(title: string): string {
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
 * PROJ-496 (R14): 30-day trash retention — purgeExpiredWikiPages permanently removes a
 * page (and its R2 attachments) once it's been soft-deleted for at least this long.
 * PROJ-865: exported so worker.ts's cron can find which workspaces have expired trash
 * with the same cutoff, without duplicating the constant.
 */
const WIKI_TRASH_RETENTION_DAYS = 30
export const WIKI_TRASH_RETENTION_SECONDS = WIKI_TRASH_RETENTION_DAYS * SECONDS_PER_DAY

/*
 * PROJ-526: caps the deletedPageIds list written into a cascade delete's activity row —
 * an unbounded BFS result (collectDescendantIds has no depth/count limit) would otherwise
 * write an arbitrarily large JSON blob into a single activity row and every list_wiki_changes
 * response covering it. deletedCount always reports the true total regardless of truncation.
 */
const MAX_DELETED_PAGE_IDS = 500

/*
 * PROJ-812: a slug shaped like a page id would make id-or-slug lookups ambiguous.
 * Checked only when a slug is newly chosen (create, rename), never when an existing
 * slug is re-validated (undelete), so a page created before this rule still restores.
 */
const assertSlugNotIdShaped = function assertSlugNotIdShaped(slug: string): void {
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
const assertSlugAvailable = async function assertSlugAvailable(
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

type WikiPageListItem = Effect.Success<ReturnType<typeof wikiData.listWikiPages>>[number] & { url: string }

type WikiSearchItem = Effect.Success<ReturnType<typeof wikiData.searchWiki>>[number] & {
  freshness: WikiFreshness | null
}

type WikiPageRead = NonNullable<Effect.Success<ReturnType<typeof wikiData.findWikiPage>>> & {
  revisionId: string | null
  url: string
  freshness: WikiFreshness | null
}

type CreatedWikiPage = WikiFrontmatterMeta & {
  id: ReturnType<typeof crypto.randomUUID>
  slug: string
  projectId: string | null
  url: string
}

type StaleWikiPageItem = Effect.Success<ReturnType<typeof wikiData.listStaleWikiPages>>[number] & {
  url: string
  freshness: WikiFreshness | null
}

type WikiTemplateItem = Effect.Success<ReturnType<typeof wikiData.listWikiTemplates>>[number] & { url: string }

interface RestoredWikiPage {
  ok: true
  id: string
  slug: string
  url: string
  restoredCount: number
}

type WikiTrashItem = Effect.Success<ReturnType<typeof wikiData.listWikiTrash>>[number] & { purgeAfter: number }

type WikiRevisionList = Effect.Success<ReturnType<typeof wikiData.listWikiRevisions>>

type WikiRevisionRead = NonNullable<Effect.Success<ReturnType<typeof wikiData.getWikiRevision>>>
interface WikiFreshnessRow {
  status: ComputeFreshnessInput['status']
  verified_at: ComputeFreshnessInput['verifiedAt']
  verify_interval: ComputeFreshnessInput['verifyInterval']
}
const wikiPageDetailColumns = fieldsInOrder([
  ['id', schema.wikiPages.id],
  ['slug', schema.wikiPages.slug],
  ['title', schema.wikiPages.title],
  ['content', schema.wikiPages.content],
  ['parent_id', schema.wikiPages.parentId],
  ['project_id', schema.wikiPages.projectId],
  ['updated_at', schema.wikiPages.updatedAt],
  // PROJ-488 (R6): denormalized frontmatter metadata.
  ['type', schema.wikiPages.type],
  ['tags', schema.wikiPages.tags],
  ['status', schema.wikiPages.status],
  ['verified_at', schema.wikiPages.verifiedAt],
  ['verified_by', schema.wikiPages.verifiedBy],
  ['owners', schema.wikiPages.owners],
  ['verify_interval', schema.wikiPages.verifyInterval],
  ['is_template', schema.wikiPages.isTemplate],
])

type RedirectedWikiPage = SelectResultFields<typeof wikiPageDetailColumns & Pick<typeof schema.wikiPages, 'version'>>

/*
 * PROJ-483: a slug with no live page may still be a former slug of one — recorded in
 * wiki_redirects when the page was renamed (updateWikiPage below). Redirects always
 * point at the page's current id, so this is a single hop regardless of how many
 * times the page has been renamed since.
 */
const resolveWikiPageByRedirect = async function resolveWikiPageByRedirect(
  orm: ReturnType<typeof drizzle<typeof schema>>,
  workspaceId: string,
  oldSlug: string,
): Promise<RedirectedWikiPage | undefined> {
  const redirect = await orm
    .select({ pageId: schema.wikiRedirects.pageId })
    .from(schema.wikiRedirects)
    .where(and(eq(schema.wikiRedirects.workspaceId, workspaceId), eq(schema.wikiRedirects.oldSlug, oldSlug)))
    .get()
  return redirect
    ? orm
        .select({ ...wikiPageDetailColumns, version: schema.wikiPages.version })
        .from(schema.wikiPages)
        .where(
          and(
            eq(schema.wikiPages.id, redirect.pageId),
            eq(schema.wikiPages.workspaceId, workspaceId),
            /*
             * PROJ-496: a redirect to a page that's since been trashed does not resolve —
             * a trashed page is treated as gone, same as a hard-deleted one, until it's
             * undeleted (see the PR description for this call).
             */
            isNull(schema.wikiPages.deletedAt),
          ),
        )
        .get()
    : undefined
}

const resolvePageByIdOrSlug = async function resolvePageByIdOrSlug(
  db: D1Database,
  idOrSlug: string,
  workspaceId: string,
): Promise<{
  id: string
  slug: string
  title: string
  content: string
  projectId: string | null
  parentId: string | null
  isTemplate: boolean
  version: number
}> {
  const orm = drizzle(db, { schema })
  const direct = await orm
    .select(
      fieldsInOrder([
        ['id', schema.wikiPages.id],
        ['slug', schema.wikiPages.slug],
        ['title', schema.wikiPages.title],
        ['content', schema.wikiPages.content],
        ['projectId', schema.wikiPages.projectId],
        ['parentId', schema.wikiPages.parentId],
        ['isTemplate', schema.wikiPages.isTemplate],
        ['version', schema.wikiPages.version],
      ]),
    )
    .from(schema.wikiPages)
    .where(
      and(
        idOrSlugMatch(idOrSlug),
        eq(schema.wikiPages.workspaceId, workspaceId),
        /*
         * PROJ-496: a trashed page is treated as gone for every normal read/write
         * entry point — only undeleteWikiPage/listWikiTrash bypass this filter.
         */
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .orderBy(idFirst(idOrSlug))
    .get()
  if (direct) {
    return direct
  }
  /*
   * PROJ-483: fall back to a redirect (old slug -> page id) so operations other
   * than getWikiPage also resolve a renamed page's previous slug rather than 404ing.
   */
  const redirected = await resolveWikiPageByRedirect(orm, workspaceId, idOrSlug)
  if (redirected) {
    return fieldsInOrder([
      ['id', redirected.id],
      ['slug', redirected.slug],
      ['title', redirected.title],
      ['content', redirected.content],
      ['projectId', redirected.project_id],
      ['parentId', redirected.parent_id],
      ['isTemplate', redirected.is_template],
      ['version', redirected.version],
    ])
  }
  throw new NotFoundError('Wiki page not found')
}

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

const buildWikiPageUpdateSet = function buildWikiPageUpdateSet(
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
const buildWikiPageUpdateDiff = function buildWikiPageUpdateDiff(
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

// The app composes its authorization policy, including workspace-level pages.
const wikiReadVisibility = function wikiReadVisibility(ctx: ServiceCtx): SQL | undefined {
  const visible = visibleProjectPredicate(ctx, schema.wikiPages.projectId)
  return visible ? or(isNull(schema.wikiPages.projectId), visible) : undefined
}

export const listWikiPages = async function listWikiPages(
  ctx: ServiceCtx,
  input: unknown,
): Promise<WikiPageListItem[]> {
  const parsed = ListPagesInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const rows = await Effect.runPromise(
    wikiData.listWikiPages(ctx.db, ctx.workspaceId, {
      ...parsed.data,
      visibility: wikiReadVisibility(ctx),
    }),
  )
  return rows.map((row) => withWikiPageUrl(row))
}

const freshnessForWikiRow = function freshnessForWikiRow(row: WikiFreshnessRow, now?: number): WikiFreshness | null {
  const metadata = fieldsInOrder([
    ['verifiedAt', row.verified_at],
    ['verifyInterval', row.verify_interval],
    ['status', row.status],
  ])
  return computeFreshness(Predicate.isNullish(now) ? metadata : { ...metadata, now })
}

const withWikiFreshness = <Row extends WikiFreshnessRow>(
  row: Row,
  now: number,
): Row & { freshness: WikiFreshness | null } => ({
  ...row,
  freshness: freshnessForWikiRow(row, now),
})

export const searchWiki = async function searchWiki(ctx: ServiceCtx, input: unknown): Promise<WikiSearchItem[]> {
  const parsed = SearchWikiInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { query, projectId, includeWorkspacePages } = parsed.data
  const ftsQuery = sanitizeFtsQuery(query)
  if (!ftsQuery) {
    return []
  }
  if (
    Predicate.isNotNullish(projectId) &&
    String.isNonEmpty(projectId) &&
    !includeWorkspacePages &&
    !(await hasProjectAccess(ctx, projectId))
  ) {
    return []
  }
  const now = currentEpochSeconds()
  const visible =
    Predicate.isNullish(projectId) || String.isEmpty(projectId) || includeWorkspacePages
      ? visibleProjectSqlFragment(ctx, 'p.project_id')
      : undefined
  const { db, workspaceId } = ctx
  const options = {
    ...parsed.data,
    now,
    visibilitySql: visible
      ? fieldsInOrder([
          ['sql', `p.project_id IS NULL OR ${visible.sql}`],
          ['params', visible.params],
        ])
      : undefined,
  }
  const rows = await Effect.runPromise(wikiData.searchWiki(db, workspaceId, ftsQuery, options))
  return rows.map((row) => withWikiFreshness(row, now))
}

export const getWikiPage = async function getWikiPage(ctx: ServiceCtx, slugOrId: string): Promise<WikiPageRead> {
  const page = await Effect.runPromise(wikiData.findWikiPage(ctx.db, ctx.workspaceId, slugOrId))
  if (!page) {
    throw new NotFoundError('Wiki page not found')
  }
  await assertWikiPageVisible(ctx, page.project_id)
  return {
    ...page,
    /*
     * PROJ-809: the revision pointer for exactly this content — the value to send back
     * as baseRevisionId. Read with the page, so a save that lands between a caller's
     * read and a separate list_wiki_revisions call can't hand them a newer base.
     */
    ...fieldsInOrder([
      ['revisionId', await Effect.runPromise(wikiData.getLatestWikiRevisionId(ctx.db, ctx.workspaceId, page.id))],
      ['url', wikiPagePath(page.slug)],
      // PROJ-489 (R7): computed/derived, not a stored column — surfaced for the page header.
      ['freshness', freshnessForWikiRow(page)],
    ]),
  }
}

/*
 * PROJ-485: "what links here" — pages that link to `slugOrId` via a resolved wiki_links
 * row. Resolves the target the same way getWikiPage does (live slug/id, then redirect
 * fallback) and enforces the same visibility check before exposing anything.
 */
export const getWikiBacklinks = async function getWikiBacklinks(
  ctx: ServiceCtx,
  slugOrId: string,
): Promise<WikiBacklink[]> {
  const orm = drizzle(ctx.db, { schema })
  const direct = await orm
    .select({ id: schema.wikiPages.id, project_id: schema.wikiPages.projectId })
    .from(schema.wikiPages)
    .where(
      and(
        idOrSlugMatch(slugOrId),
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .orderBy(idFirst(slugOrId))
    .get()
  const page = direct ?? (await resolveWikiPageByRedirect(orm, ctx.workspaceId, slugOrId))
  if (!page) {
    throw new NotFoundError('Wiki page not found')
  }
  await assertWikiPageVisible(ctx, page.project_id)
  return backlinksForResolvedPage(ctx, { id: page.id })
}

/*
 * PROJ-485: re-exported so routes/wiki.ts and mcp/wiki.ts only need to import from this
 * module, matching every other domain function's entry point.
 */
export { backfillWikiLinks, listBrokenWikiLinks } from './wiki-links.ts'

/*
 * PROJ-491 (R9): resolves create_wiki_page's `templateSlug` to seed content — the target
 * must exist and carry frontmatter `template: true`, or this throws a ValidationError
 * rather than silently falling back to blank content. Strips the `template` flag itself
 * out of the seeded content (a page created from a template isn't itself a template).
 */
const resolveTemplateContent = async function resolveTemplateContent(
  ctx: ServiceCtx,
  templateSlug: string,
): Promise<string> {
  const template = await resolvePageByIdOrSlug(ctx.db, templateSlug, ctx.workspaceId).catch((caughtError: unknown) => {
    if (caughtError instanceof NotFoundError) {
      throw new ValidationError(
        validationIssues([`templateSlug '${templateSlug}' does not resolve to an existing page`], {}),
      )
    }
    throw caughtError
  })
  await assertWikiPageVisible(ctx, template.projectId)
  const meta = parseWikiFrontmatter(template.content)
  if (!meta.isTemplate) {
    throw new ValidationError(
      validationIssues([`Page '${templateSlug}' is not a template (missing frontmatter template: true)`], {}),
    )
  }
  return stripTemplateFlag(template.content)
}

const PREFIX_START_INDEX = 0
const RANDOM_SLUG_SUFFIX_LENGTH = 8

/*
 * PROJ-517: slugify's charset can't produce "/", but a symbol-only or non-Latin title
 * can still derive an empty or over-length slug — run it through the same SlugSchema
 * the custom-slug path is validated against rather than trusting it. A title that
 * fails this (CJK, emoji-only, etc.) still gets a usable page: fall back to a short
 * opaque slug rather than hard-failing creation, since the title itself (unconstrained
 * by SlugSchema) remains the actual display name.
 */
const deriveSlugFromTitle = function deriveSlugFromTitle(title: string): string {
  const derivedSlug = SlugSchema.safeParse(slugify(title))
  if (!derivedSlug.success) {
    return `page-${crypto.randomUUID().slice(PREFIX_START_INDEX, RANDOM_SLUG_SUFFIX_LENGTH)}`
  }
  /*
   * PROJ-811/812: a title that derives a reserved or id-shaped slug gets a suffix
   * instead (a page titled "Search" becomes search-page), so it stays loadable.
   */
  const needsSuffix = RESERVED_WIKI_SLUGS.has(derivedSlug.data) || isIdShapedSlug(derivedSlug.data)
  return needsSuffix ? `${derivedSlug.data}-page` : derivedSlug.data
}

/*
 * PROJ-511: converts an un-awaited drizzle query builder (insert/update/delete) into a
 * raw D1PreparedStatement, so it can sit in the same ctx.db.batch() array as hand-written
 * SQL (wiki_fts/wiki_links) — batch() is D1's native API and only accepts
 * D1PreparedStatement, not drizzle's own query builders.
 */
const toD1Statement = function toD1Statement(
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
type GuardedPage = Readonly<{ id: string; content: string; version: number }>

class StaleWikiWriteError extends Error {
  public override name = 'StaleWikiWriteError'
}

export const { buildUnifiedDiff } = wikiData

const FTS_ROWID_RANDOM_WORD_COUNT = 2

const FTS_ROWID_MINIMUM = 1_099_511_627_776

const FTS_ROWID_HIGH_WORD_RANGE = 1_048_576

const UINT32_RANGE = 4_294_967_296

/*
 * PROJ-816: a new page's wiki_fts rowid. Random 52-bit (safe JS integer), offset past
 * the small rowids migration 0065 backfilled from wiki_pages.rowid; the unique index on
 * wiki_pages.search_rowid backs it.
 */
export const newSearchRowid = function newSearchRowid(): number {
  const [hi, lo] = crypto.getRandomValues(new Uint32Array(FTS_ROWID_RANDOM_WORD_COUNT))
  // 20 + 32 = 52 random bits; + 2^40 stays below Number.MAX_SAFE_INTEGER (2^53).
  return FTS_ROWID_MINIMUM + ((hi % FTS_ROWID_HIGH_WORD_RANGE) * UINT32_RANGE + lo)
}

const buildCreateWikiPageInsertStatement = function buildCreateWikiPageInsertStatement(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  fields: Readonly<{
    id: string
    projectId: string | null
    slug: string
    title: string
    content: string
    parentId: string | null
    now: number
    meta: ReturnType<typeof parseWikiFrontmatter>
  }>,
): D1PreparedStatement {
  const { id, projectId, slug, title, content, parentId, now, meta } = fields
  const insertPage = orm.insert(schema.wikiPages)
  const pageValues = fieldsInOrder([
    ['id', id],
    // PROJ-816
    ['searchRowid', newSearchRowid()],
    ['workspaceId', ctx.workspaceId],
    ['projectId', projectId],
    ['slug', slug],
    ['title', title],
    ['titleFold', foldWikiTitle(title)],
    ['content', content],
    ['parentId', parentId],
    ['createdById', ctx.userId],
    ['updatedById', ctx.userId],
    ['createdAt', now],
    ['updatedAt', now],
    ['type', meta.type],
    ['tags', meta.tags],
    ['status', meta.status],
    ['verifiedAt', meta.verifiedAt],
    ['verifiedBy', meta.verifiedBy],
    ['owners', meta.owners],
    ['verifyInterval', meta.verifyInterval],
    ['isTemplate', meta.isTemplate],
  ])
  return toD1Statement(ctx, insertPage.values(pageValues).toSQL())
}

/*
 * PROJ-483: assertSlugAvailable-then-insert isn't atomic — a concurrent create can win
 * the race between the check and this insert. Surface the resulting unique-index
 * violation as a structured conflict, not a raw 500.
 */
const writeCreateWikiPageBatch = async function writeCreateWikiPageBatch(
  ctx: ServiceCtx,
  statements: D1PreparedStatement[],
  slug: string,
): Promise<void> {
  try {
    await ctx.db.batch(statements)
  } catch (caughtError) {
    if (isUniqueConstraintError(caughtError)) {
      throw new ConflictError(`Slug '${slug}' is already in use`)
    }
    throw caughtError
  }
}

/*
 * PROJ-493 (R11): a subtree watcher on an ancestor is notified of a page newly created
 * underneath them (there's no possible DIRECT watch on `id` yet — it didn't exist until
 * this insert). Template pages never notify (see wiki-watchers.ts).
 */
const finalizeWikiPageCreate = async function finalizeWikiPageCreate(
  ctx: ServiceCtx,
  fields: Readonly<{
    id: string
    parentId: string | null
    slug: string
    title: string
    meta: ReturnType<typeof parseWikiFrontmatter>
  }>,
): Promise<void> {
  const { id, parentId, slug, title, meta } = fields
  await recordActivity(ctx, { action: 'created', entityId: id, entityType: 'wiki_page' })
  if (!meta.isTemplate) {
    await notifyWikiWatchers(ctx, { action: 'created', pageId: id, parentId, slug, title })
  }
}

/*
 * PROJ-816: wiki_fts rows are keyed by the page's search_rowid, so both the insert and
 * the delete below are rowid lookups instead of a scan over the UNINDEXED page_id column.
 */
const FTS_ROWID_OF_PAGE = '(SELECT search_rowid FROM wiki_pages WHERE id = ? AND workspace_id = ?)'

/*
 * PROJ-486/PROJ-511: builds (without executing) the INSERT that mirrors a page into
 * wiki_fts. tags is passed in explicitly rather than re-read from the DB — callers
 * already know the post-write title/content/tags before any statement runs, since that's
 * what lets these statements sit alongside the content write in one atomic batch.
 */
const buildFtsInsertStatements = function buildFtsInsertStatements(
  ctx: ServiceCtx,
  id: string,
  title: string,
  content: string,
  tags: Readonly<string[]>,
): D1PreparedStatement[] {
  /*
   * PROJ-488: tags is space-joined — wiki_fts's default unicode61 tokenizer splits on
   * non-alphanumeric, so a comma join would tokenize identically, but space matches how
   * title/content are naturally tokenized.
   */
  return [
    // A page written outside this module (or before 0065) may have no search_rowid yet.
    ctx.db
      .prepare('UPDATE wiki_pages SET search_rowid = ? WHERE id = ? AND workspace_id = ? AND search_rowid IS NULL')
      .bind(newSearchRowid(), id, ctx.workspaceId),
    ctx.db
      .prepare(
        `INSERT INTO wiki_fts (rowid, page_id, workspace_id, title, content, tags)
				 VALUES (${FTS_ROWID_OF_PAGE}, ?, ?, ?, ?, ?)`,
      )
      .bind(id, ctx.workspaceId, id, ctx.workspaceId, title, content, tags.join(' ')),
  ]
}

const prepareWikiPageContent = async function prepareWikiPageContent(
  ctx: ServiceCtx,
  {
    resolvedProjectId,
    parentId,
    projectId,
    templateSlug,
    content,
  }: {
    resolvedProjectId: string | null
    parentId: string | null
    projectId: string | undefined
    templateSlug: string | undefined
    content: string | undefined
  },
): Promise<string> {
  await requireWikiWrite(ctx, resolvedProjectId)
  if (Predicate.isNotNullish(parentId) && String.isNonEmpty(parentId)) {
    await validateNewPageParent(ctx, parentId, projectId)
  }

  return Predicate.isNotNullish(templateSlug) && String.isNonEmpty(templateSlug)
    ? resolveTemplateContent(ctx, templateSlug)
    : (content ?? '')
}

const insertWikiPage = async function insertWikiPage(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  {
    content,
    id,
    meta,
    now,
    parentId,
    projectId,
    slug,
    title,
  }: {
    content: string
    id: string
    meta: WikiFrontmatterMeta
    now: number
    parentId: string | null
    projectId: string | null
    slug: string
    title: string
  },
): Promise<void> {
  const insertStatement = buildCreateWikiPageInsertStatement(ctx, orm, {
    content,
    id,
    meta,
    now,
    parentId,
    projectId,
    slug,
    title,
  })
  /*
   * PROJ-485: parse [[Target]]/URL links out of the new page's content into wiki_links.
   * PROJ-511: resolution (the async reads inside this call) happens before any of these
   * statements exist, so by the time the batch below runs there's nothing left to throw
   * mid-write — the content row, its FTS mirror, and its wiki_links all land atomically.
   */
  const linkStatements = await buildWikiLinksReindexStatements(ctx, orm, id, content)
  /*
   * PROJ-814: other pages' links whose raw text names this page by its title/slug and
   * are still unresolved (created before this page existed) become resolved to it now,
   * without those pages needing to be re-saved.
   */
  const incomingLinkStatement = buildResolveIncomingLinksStatement(ctx, { id, slug, title })

  await writeCreateWikiPageBatch(
    ctx,
    [
      insertStatement,
      ...buildFtsInsertStatements(ctx, id, title, content, meta.tags),
      ...linkStatements,
      incomingLinkStatement,
    ],
    slug,
  )
}

export const createWikiPage = async function createWikiPage(ctx: ServiceCtx, input: unknown): Promise<CreatedWikiPage> {
  const parsed = CreatePageSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { title, projectId, slug: customSlug, templateSlug } = parsed.data
  const parentId = parsed.data.parentId ?? null
  const resolvedProjectId = projectId ?? null

  const content = await prepareWikiPageContent(ctx, {
    resolvedProjectId,
    parentId,
    projectId,
    templateSlug,
    content: parsed.data.content,
  })

  const orm = drizzle(ctx.db, { schema })
  if (Predicate.isNotNullish(customSlug)) {
    assertSlugNotIdShaped(customSlug)
  }
  const slug = customSlug ?? deriveSlugFromTitle(title)
  await assertSlugAvailable(orm, ctx.workspaceId, slug)
  const id = crypto.randomUUID()
  const now = currentEpochSeconds()
  /*
   * PROJ-488 (R6): parse+validate the optional frontmatter block up front, so an
   * invalid frontmatter throws before any row is written (never a partial create).
   */
  const meta = parseWikiFrontmatter(content)

  await insertWikiPage(ctx, orm, { content, id, meta, now, parentId, projectId: resolvedProjectId, slug, title })
  await finalizeWikiPageCreate(ctx, { id, meta, parentId, slug, title })
  return {
    ...fieldsInOrder([
      ['id', id],
      ['slug', slug],
      ['projectId', resolvedProjectId],
      ['url', wikiPagePath(slug)],
    ]),
    ...meta,
  }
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
const getLatestRevisionId = async function getLatestRevisionId(db: D1Database, pageId: string): Promise<string | null> {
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
const batchGuarded = async function batchGuarded(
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

const staleConflict = async function staleConflict(ctx: ServiceCtx, pageId: string): Promise<ConflictError> {
  return new ConflictError('Wiki page was modified by another write; re-read and retry', {
    currentRevisionId: await getLatestRevisionId(ctx.db, pageId),
  })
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
const resolveBaseContent = async function resolveBaseContent(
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
const assertRevisionBelongsToPage = async function assertRevisionBelongsToPage(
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

/*
 * PROJ-486/PROJ-511: mirrors issues.ts's reindexIssueFts — delete-then-reinsert the
 * wiki_fts mirror row after a title/content edit, as a pair of statements meant to run in
 * the same db.batch() as the page's content write (services/wiki.ts#updateWikiPage/
 * createWikiPage/patchWikiPage), not sequentially afterward.
 */
const buildFtsReindexStatements = function buildFtsReindexStatements(
  ctx: ServiceCtx,
  id: string,
  title: string,
  content: string,
  tags: string[],
): D1PreparedStatement[] {
  return [
    ctx.db.prepare(`DELETE FROM wiki_fts WHERE rowid = ${FTS_ROWID_OF_PAGE}`).bind(id, ctx.workspaceId),
    ...buildFtsInsertStatements(ctx, id, title, content, tags),
  ]
}

/*
 * PROJ-511: the tags column isn't part of `data` for a title-only update (content
 * undefined, so frontmatter was never reparsed) — read it so the FTS row being rebuilt
 * doesn't lose the page's existing tags. A plain read before any write statement is
 * built, not a read sandwiched between writes, so it carries none of the old
 * read-after-write ordering risk this function used to have.
 */
const currentPageTags = async function currentPageTags(
  orm: ReturnType<typeof drizzle<typeof schema>>,
  ctx: ServiceCtx,
  id: string,
): Promise<string[]> {
  const row = await orm
    .select({ tags: schema.wikiPages.tags })
    .from(schema.wikiPages)
    .where(and(eq(schema.wikiPages.id, id), eq(schema.wikiPages.workspaceId, ctx.workspaceId)))
    .get()
  return row?.tags ?? []
}

/*
 * PROJ-816: must run BEFORE the pages themselves are deleted (it finds the FTS rowids
 * through wiki_pages.search_rowid).
 * PROJ-486: chunked so a cascade delete of a large subtree stays under D1's 100-bound
 * parameter cap (services/sql.ts#inChunks).
 */
const deleteWikiFtsEntries = async function deleteWikiFtsEntries(ctx: ServiceCtx, pageIds: string[]): Promise<void> {
  await inChunks(pageIds, async (chunk) => {
    const placeholders = chunk.map(() => '?').join(',')
    await ctx.db
      .prepare(
        `DELETE FROM wiki_fts WHERE rowid IN (
				   SELECT search_rowid FROM wiki_pages WHERE id IN (${placeholders}) AND workspace_id = ?)`,
      )
      .bind(...chunk, ctx.workspaceId)
      .run()
    return []
  })
}

const buildWikiRevisionStatement = function buildWikiRevisionStatement(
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

const buildWikiRedirectStatement = function buildWikiRedirectStatement(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    now,
    page,
  }: Readonly<{
    now: number
    page: Pick<Awaited<ReturnType<typeof resolvePageByIdOrSlug>>, 'id' | 'slug'>
  }>,
): D1PreparedStatement {
  const insertRedirect = orm.insert(schema.wikiRedirects)
  const redirectValues = fieldsInOrder([
    ['id', crypto.randomUUID()],
    ['workspaceId', ctx.workspaceId],
    ['oldSlug', page.slug],
    ['pageId', page.id],
    ['createdAt', now],
  ])
  const redirect = insertRedirect.values(redirectValues)
  const redirectTarget = Array.make(schema.wikiRedirects.workspaceId, schema.wikiRedirects.oldSlug)
  const redirectSet = fieldsInOrder([
    ['pageId', page.id],
    ['createdAt', now],
  ])
  const redirectConflict = fieldsInOrder([
    ['target', redirectTarget],
    ['set', redirectSet],
  ])
  return toD1Statement(ctx, redirect.onConflictDoUpdate(redirectConflict).toSQL())
}

/*
 * Builds the batch of statements for a single updateWikiPage call — content revision
 * snapshot, the page row update itself, FTS/link reindex, and the redirect upsert on
 * rename. Extracted from updateWikiPage to keep that function's own complexity/length
 * down; behavior (including the PROJ-511 atomicity guarantee — all of this lands in one
 * ctx.db.batch() call in the caller) is unchanged.
 */
const buildUpdateWikiPageStatements = function buildUpdateWikiPageStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  opts: Readonly<{
    now: number
    isRename: boolean
    meta: ReturnType<typeof parseWikiFrontmatter> | undefined
  }>,
  fields: Readonly<{
    title?: string
    content?: string
    parentId?: string | null
    slug?: string
    summary?: string
  }>,
): D1PreparedStatement[] {
  const { now, isRename, meta } = opts
  const { title, content, parentId, slug, summary } = fields
  const statements: D1PreparedStatement[] = []

  if (Predicate.isNotNullish(content)) {
    /*
     * PROJ-484: title snapshot is the page's title as of THIS revision (i.e. before
     * this update applies any new title) — consistent with content, which snapshots
     * the pre-edit value too. summary is this edit's optional changelog note.
     */
    statements.push(buildWikiRevisionStatement(ctx, orm, { now, page, readSummary: () => summary }))
  }

  const setData = buildWikiPageUpdateSet(now, ctx.userId, { content, meta, parentId, slug, title })
  const pageUpdate = orm.update(schema.wikiPages).set(setData).where(eq(schema.wikiPages.id, page.id))
  statements.push(toD1Statement(ctx, pageUpdate.toSQL()))

  /*
   * FTS and link-graph reindex statements are built separately by the caller (both need
   * an async lookup — current tags / link-target resolution — before their statements
   * exist) and concatenated onto this array; see updateWikiPage.
   */

  if (isRename) {
    /*
     * Upsert: the old slug may already carry a stale redirect from an earlier rename
     * of some other page — this rename takes ownership of it.
     */
    statements.push(buildWikiRedirectStatement(ctx, orm, { now, page }))
  }

  return statements
}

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

/*
 * PROJ-486/PROJ-520: FTS is only reindexed when title or content actually changed — a
 * parentId/slug-only update leaves the FTS mirror row untouched, matching the old
 * reindexWikiFts's early-return. PROJ-485: outgoing links are derived purely from
 * content, so they're only reindexed when content actually changed.
 */
const buildUpdateWikiPageReindexStatements = async function buildUpdateWikiPageReindexStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  fields: Readonly<{
    title: string | undefined
    content: string | undefined
    meta: ReturnType<typeof parseWikiFrontmatter> | undefined
  }>,
): Promise<D1PreparedStatement[]> {
  const { title, content, meta } = fields
  const statements: D1PreparedStatement[] = []
  if (Predicate.isNotNullish(title) || Predicate.isNotNullish(content)) {
    const finalTitle = title ?? page.title
    const finalContent = content ?? page.content
    const tags = Predicate.isNotNullish(meta) ? meta.tags : await currentPageTags(orm, ctx, page.id)
    statements.push(...buildFtsReindexStatements(ctx, page.id, finalTitle, finalContent, tags))
  }
  if (Predicate.isNotNullish(content)) {
    statements.push(...(await buildWikiLinksReindexStatements(ctx, orm, page.id, content)))
  }
  return statements
}

/*
 * PROJ-483: assertSlugAvailable-then-update isn't atomic — a concurrent rename can win
 * the race between the check and this update. Surface the resulting unique-index
 * violation as a structured conflict, not a raw 500.
 */
const writeUpdateWikiPageBatch = async function writeUpdateWikiPageBatch(
  ctx: ServiceCtx,
  page: GuardedPage,
  statements: Readonly<D1PreparedStatement[]>,
  isRename: boolean,
  slug: string | undefined,
): Promise<void> {
  try {
    await batchGuarded(ctx, page, statements)
  } catch (caughtError) {
    if (caughtError instanceof StaleWikiWriteError) {
      throw await staleConflict(ctx, page.id)
    }
    if (isRename && isUniqueConstraintError(caughtError)) {
      throw new ConflictError(`Slug '${slug}' is already in use`)
    }
    throw caughtError
  }
}

/*
 * PROJ-493 (R11): covers plain edits, verify_wiki_page, and restore (all routed through
 * this function). meta is only recomputed when content changed — otherwise fall back to
 * the page's existing isTemplate, which this write left untouched.
 */
const finalizeWikiPageUpdate = async function finalizeWikiPageUpdate(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  fields: Readonly<{
    title: string | undefined
    content: string | undefined
    parentId: string | null | undefined
    slug: string | undefined
    meta: ReturnType<typeof parseWikiFrontmatter> | undefined
  }>,
): Promise<void> {
  const { title, content, parentId, slug, meta } = fields
  await recordActivity(ctx, {
    entityType: 'wiki_page',
    entityId: page.id,
    action: 'updated',
    diff: buildWikiPageUpdateDiff({ content, title }),
  })

  const isTemplate = meta?.isTemplate ?? page.isTemplate
  if (!isTemplate) {
    const watcherParentId = Option.getOrElse(Option.fromUndefinedOr(parentId), () => page.parentId)
    await notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: watcherParentId,
      slug: slug ?? page.slug,
      title: title ?? page.title,
      action: 'updated',
    })
  }
}

const appendWikiIncomingLinkUpdates = async function appendWikiIncomingLinkUpdates(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  {
    title,
    slug,
    isRename,
    statements,
  }: { title: string | undefined; slug: string | undefined; isRename: boolean; statements: D1PreparedStatement[] },
): Promise<void> {
  const titleChanged = Predicate.isNotNullish(title) && title !== page.title
  if (titleChanged || isRename) {
    // PROJ-818: link folds must be filled before matching
    await healTitleFolds(ctx)
    const finalTitle = title ?? page.title
    const finalSlug = slug ?? page.slug
    statements.push(
      buildResolveIncomingLinksStatement(
        ctx,
        fieldsInOrder([
          ['id', page.id],
          ['title', finalTitle],
          ['slug', finalSlug],
        ]),
      ),
      buildUnresolveStaleIncomingLinksStatement(
        ctx,
        fieldsInOrder([
          ['id', page.id],
          ['title', finalTitle],
          ['slug', finalSlug],
        ]),
        fieldsInOrder([
          ['title', page.title],
          ['slug', page.slug],
        ]),
      ),
    )
  }
}

const validateWikiPageUpdate = async function validateWikiPageUpdate(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  { baseRevisionId, parentId }: { baseRevisionId: string | null | undefined; parentId: string | null | undefined },
): Promise<void> {
  await assertNoUpdateConflict(ctx.db, page, baseRevisionId)

  if (Predicate.isNotNullish(parentId)) {
    await validateUpdatedPageParent(ctx, parentId, page)
  }
}

export const updateWikiPage = async function updateWikiPage(
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Promise<{ ok: boolean; url: string }> {
  const parsed = UpdatePageSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { title, content, parentId, slug, baseRevisionId, summary } = parsed.data
  const page = await resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId)
  await requireWikiWrite(ctx, page.projectId)
  const now = currentEpochSeconds()
  const orm = drizzle(ctx.db, { schema })

  await validateWikiPageUpdate(ctx, page, { baseRevisionId, parentId })

  /*
   * PROJ-488 (R6): parse+validate frontmatter up front (before any write) when content
   * changes, so invalid frontmatter throws before the revision insert below — never a
   * partial update. `undefined` (not reparsed) means the update doesn't touch content,
   * so buildWikiPageUpdateSet leaves the page's existing metadata columns untouched.
   */
  const meta = Predicate.isNotNullish(content) ? parseWikiFrontmatter(content) : undefined

  /*
   * PROJ-483: renaming the slug — check the new slug isn't already live, then leave a
   * redirect from the old slug to this page so existing links keep resolving.
   */
  const isRename = Predicate.isNotNullish(slug) && slug !== page.slug
  if (isRename) {
    assertSlugNotIdShaped(slug)
    await assertSlugAvailable(orm, ctx.workspaceId, slug, page.id)
  }

  /*
   * PROJ-484: a revision snapshots a CONTENT edit; a title-only update (content
   * undefined) has nothing to diff against later, so it doesn't create a revision row
   * and any `summary` passed alongside a title-only update is silently dropped rather
   * than stored somewhere with no corresponding snapshot.
   *
   * PROJ-520 / PROJ-919: the revision pointer only advances on a content edit, so
   * baseRevisionId (the check above) says nothing about metadata. What stops a
   * title/slug/parent-only write from being silently overwritten is the write guard:
   * it compares the page's `version`, which every write bumps, so a write that lands
   * between this call's read and its batch → 409, whatever it changed. Callers that
   * hold no base at all — moves (parentId only) and renames from the web UI, and any
   * MCP caller that omits baseRevisionId — are last-write-wins against writes that
   * finished before their request arrived; that's documented on update_wiki_page.
   * PROJ-511: every statement below is collected, not awaited, and executed as one
   * ctx.db.batch() call — the content write, its revision snapshot, its wiki_fts
   * mirror, and its wiki_links reindex all land atomically. A throw anywhere in the
   * resolution work above (frontmatter parse, link-target resolution inside
   * buildWikiLinksReindexStatements) happens before any of these exist, so it can no
   * longer leave the page updated with a stale/wiped links or FTS row.
   */
  const statements = buildUpdateWikiPageStatements(
    ctx,
    orm,
    page,
    { isRename, meta, now },
    { content, parentId, slug, summary, title },
  )
  statements.push(...(await buildUpdateWikiPageReindexStatements(ctx, orm, page, { content, meta, title })))

  /*
   * PROJ-814: a title and/or slug change can make this page newly match (or stop
   * matching) other pages' raw link text — re-resolve both directions in the same
   * batch as the rename itself.
   */
  await appendWikiIncomingLinkUpdates(ctx, page, { title, slug, isRename, statements })

  await writeUpdateWikiPageBatch(ctx, page, statements, isRename, slug)
  await finalizeWikiPageUpdate(ctx, page, { content, meta, parentId, slug, title })

  return { ok: true, url: wikiPagePath(slug ?? page.slug) }
}

interface WikiVerificationReply {
  freshness: WikiFreshness | null
  ok: true
  url: string
  verifiedAt: WikiFrontmatterMeta['verifiedAt']
  verifiedBy: WikiFrontmatterMeta['verifiedBy']
}

const wikiVerificationReply = function wikiVerificationReply(
  meta: WikiFrontmatterMeta,
  page: Pick<Awaited<ReturnType<typeof resolvePageByIdOrSlug>>, 'slug'>,
  now: number,
): WikiVerificationReply {
  return fieldsInOrder([
    ['ok', true],
    ['verifiedAt', meta.verifiedAt],
    ['verifiedBy', meta.verifiedBy],
    ['url', wikiPagePath(page.slug)],
    [
      'freshness',
      computeFreshness({ verifiedAt: meta.verifiedAt, verifyInterval: meta.verifyInterval, status: meta.status, now }),
    ],
  ])
}

/*
 * PROJ-489 (R7): stamps verified_at/verified_by using the CALLING user's identity —
 * never a caller-supplied value, so an agent can't backdate/forge another user's
 * verification. Frontmatter (not just the denormalized columns) is the canonical source
 * (PRD principle 1), so this rewrites the page's content frontmatter block and routes
 * through updateWikiPage's normal content-write path (revision snapshot, frontmatter
 * re-parse into columns, FTS/link reindex, activity log) rather than UPDATE-ing the
 * verified_at/verified_by columns directly — that would drift out of sync with content
 * the moment someone next makes an unrelated content-only edit (parseWikiFrontmatter
 * would re-parse the page's still-stale frontmatter and silently wipe the stamp).
 */
export const verifyWikiPage = async function verifyWikiPage(
  ctx: ServiceCtx,
  idOrSlug: string,
): Promise<WikiVerificationReply> {
  const page = await resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId)
  await requireWikiWrite(ctx, page.projectId)

  const orm = drizzle(ctx.db, { schema })
  const user = await orm
    .select({ email: schema.users.email })
    .from(schema.users)
    .where(eq(schema.users.id, ctx.userId))
    .get()
  if (!user) {
    throw new NotFoundError('Calling user not found')
  }

  /*
   * PROJ-489: stamping the frontmatter is a read-modify-write of the WHOLE content, so
   * without a base revision a content edit landing between the read and the write would
   * be silently reverted by a verification click — exactly the loss PROJ-484 added
   * optimistic locking for. Read the base revision id BEFORE the content it describes:
   * a writer racing us either lands before both reads (we stamp on top of their edit) or
   * bumps the latest revision past our base (updateWikiPage rejects with a conflict).
   */
  const baseRevisionId = await getLatestRevisionId(ctx.db, page.id)
  const current = await resolvePageByIdOrSlug(ctx.db, page.id, ctx.workspaceId)

  const now = currentEpochSeconds()
  const newContent = stampWikiFrontmatterVerification(current.content, now, user.email)
  await updateWikiPage(
    ctx,
    page.id,
    fieldsInOrder([
      ['content', newContent],
      ['summary', 'Verified'],
      ['baseRevisionId', baseRevisionId],
    ]),
  )

  /*
   * Re-derive from the same frontmatter just written, so the response matches exactly
   * what a subsequent read would parse back out (rather than re-fetching the page).
   */
  const meta = parseWikiFrontmatter(newContent)
  return wikiVerificationReply(meta, page, now)
}

/*
 * PROJ-489 (R7): the maintenance queue — pages that are computed-stale (verify_interval
 * elapsed), unverified (verify_interval declared but never verified), or explicitly
 * `status: stale|deprecated`. Same condition as searchWiki's ranking demotion
 * (staleWikiPageCondition above), so "what search demotes" and "what this queue lists"
 * never disagree.
 */
export const listStaleWikiPages = async function listStaleWikiPages(
  ctx: ServiceCtx,
  input: unknown,
): Promise<StaleWikiPageItem[]> {
  const parsed = ListStaleWikiPagesInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { projectId, includeWorkspacePages } = parsed.data

  // PROJ-311: same as searchWiki — querying a project the caller can't see returns nothing.
  if (
    Predicate.isNotNullish(projectId) &&
    String.isNonEmpty(projectId) &&
    !includeWorkspacePages &&
    !(await hasProjectAccess(ctx, projectId))
  ) {
    return []
  }

  const now = currentEpochSeconds()
  const rows = await Effect.runPromise(
    wikiData.listStaleWikiPages(ctx.db, ctx.workspaceId, {
      ...parsed.data,
      now,
      visibility:
        Predicate.isNullish(projectId) || String.isEmpty(projectId) || includeWorkspacePages
          ? wikiReadVisibility(ctx)
          : undefined,
    }),
  )
  return rows.map((row) => withWikiFreshness(withWikiPageUrl(row), now))
}

/*
 * PROJ-490 (R8): a "section" is a markdown ATX heading (`#`..`######`) plus every
 * line up to the next heading of ANY level (or end of document). Headings are
 * addressed by their exact trimmed text; nested subheadings become their own
 * separate sections rather than being folded into their parent's — flat and
 * predictable, and it's what makes the heading lookup a simple linear scan.
 */
const ATX_HEADING_RE = /^(?<markers>#{1,6})\s+(?<heading>.+?)\s*#*\s*$/u

/*
 * PROJ-490: a `#` at the start of a line is only a heading in ordinary block context.
 * Two other blocks routinely contain lines that look exactly like one and must be
 * skipped, or section boundaries land inside them and a patch shreds the page:
 *   - fenced code blocks — `# install deps` in a ```bash block is the single most
 *     common line in a runbook, the PRD's headline page type;
 *   - the leading YAML frontmatter block — `# a yaml comment` sits before any real
 *     heading, so "patching" it would rewrite the metadata block itself.
 */
const FENCE_RE = /^\s{0,3}(?<marker>`{3,}|~{3,})/u
const FRONTMATTER_DELIM_RE = /^---\s*$/u

const FIRST_MARKDOWN_LINE = 0

interface HeadingSection {
  heading: string
  level: number
  startLine: number
  endLine: number
}

type HeadingStart = Omit<HeadingSection, 'endLine'>

interface HeadingScan {
  fence: string | undefined
  headings: HeadingStart[]
  inFrontmatter: boolean
}

const recordHeadingStart = function recordHeadingStart(headings: HeadingStart[], line: string, index: number): void {
  const match = ATX_HEADING_RE.exec(line)
  if (match) {
    headings.push(
      fieldsInOrder([
        ['level', match[1].length],
        ['heading', match[2].trim()],
        ['startLine', index],
      ]),
    )
  }
}

const scanHeadingLine = function scanHeadingLine(state: HeadingScan, line: string, index: number): HeadingScan {
  if (state.inFrontmatter) {
    return index > FIRST_MARKDOWN_LINE && FRONTMATTER_DELIM_RE.test(line) ? { ...state, inFrontmatter: false } : state
  }
  const marker = FENCE_RE.exec(line)?.groups?.marker
  const { fence } = state
  if (Predicate.isNotNullish(fence)) {
    // A closing fence must use the same character and be at least as long.
    return Predicate.isNotNullish(marker) && marker.startsWith(fence[0]) && marker.length >= fence.length
      ? { ...state, fence: undefined }
      : state
  }
  if (Predicate.isNotNullish(marker)) {
    return { ...state, fence: marker }
  }
  recordHeadingStart(state.headings, line, index)
  return state
}

const parseHeadingSections = function parseHeadingSections(content: string): HeadingSection[] {
  const lines = content.split('\n')
  // A frontmatter block only counts when `---` is the very first line.
  const initial: HeadingScan = {
    fence: undefined,
    headings: [],
    inFrontmatter: Array.isArrayNonEmpty(lines) && FRONTMATTER_DELIM_RE.test(lines[0]),
  }
  const { headings } = Iterable.reduce(lines, initial, scanHeadingLine)
  return headings.map((heading, index) => {
    const nextIndex = Number.increment(index)
    return fieldsInOrder([
      ['heading', heading.heading],
      ['level', heading.level],
      ['startLine', heading.startLine],
      ['endLine', nextIndex < headings.length ? headings[nextIndex].startLine : lines.length],
    ])
  })
}

const findSections = function findSections(sections: Readonly<HeadingSection[]>, heading: string): HeadingSection[] {
  const target = heading.trim()
  return sections.filter((section) => section.heading === target)
}

const extractSectionText = function extractSectionText(content: string, section: HeadingSection): string {
  return content.split('\n').slice(section.startLine, section.endLine).join('\n')
}

const trimTrailingBlankLines = function trimTrailingBlankLines(lines: Readonly<string[]>): string[] {
  const out = [...lines]
  while (Array.isArrayNonEmpty(out) && String.isEmpty(Array.lastNonEmpty(out).trim())) {
    out.pop()
  }
  return out
}

const trimLeadingBlankLines = function trimLeadingBlankLines(lines: Readonly<string[]>): string[] {
  const out = [...lines]
  while (Array.isArrayNonEmpty(out) && String.isEmpty(out[0].trim())) {
    out.shift()
  }
  return out
}

/*
 * PROJ-490: appends at the absolute end of the document, with a single blank-line
 * separator. Never section-scoped, so it has no target section to conflict-check —
 * see patchWikiPage's comment on why append_to_page skips the section-lock entirely.
 */
const appendToPageEnd = function appendToPageEnd(content: string, text: string): string {
  const trimmed = content.replace(/\s+$/u, '')
  if (String.isEmpty(trimmed)) {
    return `${text.trimEnd()}\n`
  }
  return `${trimmed}\n\n${text.trimEnd()}\n`
}

type SectionPatch = Extract<
  PatchWikiPageInput,
  { op: 'append_to_section' | 'replace_section' | 'insert_after_heading' }
>

const sectionBodyAfterPatch = function sectionBodyAfterPatch(
  bodyLines: Readonly<string[]>,
  patch: SectionPatch,
): string[] {
  if (patch.op === 'append_to_section') {
    const trimmedBody = trimTrailingBlankLines(bodyLines)
    return Array.isArrayNonEmpty(trimmedBody) ? [...trimmedBody, '', ...patch.text.split('\n')] : patch.text.split('\n')
  }
  if (patch.op === 'replace_section') {
    return String.isEmpty(patch.text.trim()) ? [] : patch.text.split('\n')
  }
  const trimmedBody = trimTrailingBlankLines(trimLeadingBlankLines(bodyLines))
  return Array.isArrayNonEmpty(trimmedBody) ? [...patch.text.split('\n'), '', ...trimmedBody] : patch.text.split('\n')
}

/*
 * PROJ-490: applies one of the three heading-addressed ops to `content`, given the
 * section it resolved to (already confirmed to exist in the CURRENT content by the
 * caller). The heading line itself is always preserved — only the body under it
 * (append_to_section/replace_section) or the position right after it
 * (insert_after_heading) changes.
 */
const applySectionOp = function applySectionOp(content: string, section: HeadingSection, patch: SectionPatch): string {
  const lines = content.split('\n')
  const before = lines.slice(FIRST_MARKDOWN_LINE, section.startLine)
  const headingLine = lines[section.startLine]
  const bodyLines = lines.slice(Number.increment(section.startLine), section.endLine)
  const afterLines = lines.slice(section.endLine)

  const newSectionLines = [headingLine, ...sectionBodyAfterPatch(bodyLines, patch)]
  const separator = Array.isArrayNonEmpty(afterLines) ? [''] : []
  return [...before, ...newSectionLines, ...separator, ...afterLines].join('\n')
}

/*
 * PROJ-490 (R8): patch_wiki_page — section-addressed patch ops so multiple agents can
 * co-edit disjoint parts of the same page without conflicting.
 *
 * Conflict detection is deliberately SECTION-scoped, not whole-page: reusing
 * updateWikiPage's baseRevisionId-vs-latest-revision check verbatim would make two
 * agents patching two different sections of the same page conflict with each other
 * just because the page's overall revision advanced — which defeats the entire point
 * of section patch ops (PRD R8: "disjoint-section writes never conflict"). Instead:
 *   1. Resolve the target section in the page's CURRENT content. Missing there ->
 *      NotFoundError with the current heading list (covers both "never existed" and
 *      "existed at base but was deleted/renamed since" — same response shape for both,
 *      since from the caller's perspective they're indistinguishable: the heading they
 *      asked for isn't there to patch).
 *   2. If baseRevisionId doesn't match the page's current latest revision, resolve
 *      the SAME section's text as of baseRevisionId (via the same resolveBaseContent
 *      helper update_wiki_page uses for its whole-page diff) and compare only that
 *      section's text, base vs current. Only reject if that comparison differs —
 *      edits to other sections in between never trip this check.
 * Tradeoff accepted: this compares base-section-text directly against current-section-
 * text, skipping over any intermediate revisions. A section that was edited and then
 * edited BACK to its original text between base and now is (correctly) treated as no
 * conflict — but a section edited by someone else and then re-edited to a different
 * value that happens to text-match some intermediate state is not distinguished from
 * "unchanged since base". This is the same class of approximation update_wiki_page
 * already accepts for its whole-page check (see getLatestRevisionId's TOCTOU note
 * above) — full section-level history tracking is out of scope for R8.
 *
 * append_to_page is exempt from the section-lock entirely: there is no section to
 * compare it against, and it never conflicts with edits to OTHER sections. It is NOT
 * truly race-free, though — this is a whole-page read (currentContent)/modify/write,
 * so two concurrent appends can still race: both read content C, compute C+A and C+B,
 * and the second UPDATE silently overwrites the first (lost update, no conflict
 * surfaced, both callers see 200). See PROJ-524 for tracking; fixing this for real
 * needs either a SQL-level `content = content || ?` append or an optimistic-lock retry,
 * which is out of scope here. baseRevisionId is still required on the input for API
 * consistency and because a revision snapshot is still created either way.
 */
const findUniqueSectionOrThrow = function findUniqueSectionOrThrow(
  currentSections: Readonly<HeadingSection[]>,
  heading: string,
): HeadingSection {
  const currentMatches = findSections(currentSections, heading)
  if (Array.isArrayEmpty(currentMatches)) {
    throw new NotFoundError(`Heading '${heading}' not found`, {
      currentHeadings: currentSections.map((section) => section.heading),
    })
  }
  /*
   * PROJ-490: heading text is the whole address, so a page carrying the same heading
   * twice (a "## Notes" under two different parents, or an H1 and H2 that read the
   * same) has no unambiguous target. Silently taking the first match would write to a
   * section the caller never looked at — rejected instead, per the PRD's "integrity
   * over convenience" principle.
   */
  if (hasMultipleItems(currentMatches)) {
    throw new ValidationError(
      validationIssues(
        [
          `Heading '${heading}' is ambiguous — it appears ${currentMatches.length} times ` +
            `(levels ${currentMatches.map((selectedHeading) => `h${selectedHeading.level}`).join(', ')}); ` +
            'patch operations need a unique heading',
        ],
        /*
         * PROJ-523: alongside the prose, expose which heading levels collided as a
         * structured field — an agent shouldn't have to regex the sentence to recover
         * this, and NotFoundError's sibling case already hands back currentHeadings.
         */
        { heading: currentMatches.map((selectedHeading) => `h${selectedHeading.level}`) },
      ),
    )
  }
  return currentMatches[0]
}

const assertNoSectionPatchConflict = async function assertNoSectionPatchConflict(
  ctx: ServiceCtx,
  page: GuardedPage,
  currentSection: HeadingSection,
  data: Readonly<{ baseRevisionId: string | null; heading: string }>,
): Promise<void> {
  const currentRevisionId = await getLatestRevisionId(ctx.db, page.id)
  if (currentRevisionId === data.baseRevisionId) {
    return
  }
  const baseContent = await resolveBaseContent(ctx.db, page, data.baseRevisionId)
  /*
   * A heading that was absent — or ambiguous — at base but resolves uniquely now means
   * the section itself changed shape underneath the caller, so the empty base text
   * below (correctly) trips the conflict check.
   */
  const baseMatches = findSections(parseHeadingSections(baseContent), data.heading)
  const baseSectionText = hasSingleItem(baseMatches) ? extractSectionText(baseContent, baseMatches[0]) : ''
  const currentSectionText = extractSectionText(page.content, currentSection)
  if (baseSectionText !== currentSectionText) {
    throw new ConflictError(`Section '${data.heading}' has been modified since baseRevisionId; rebase and retry`, {
      currentRevisionId,
      diff: buildUnifiedDiff(baseSectionText, currentSectionText),
    })
  }
}

const resolveSectionPatchContent = async function resolveSectionPatchContent(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: Extract<PatchWikiPageInput, { op: 'append_to_section' | 'replace_section' | 'insert_after_heading' }>,
): Promise<string> {
  const currentSections = parseHeadingSections(page.content)
  const currentSection = findUniqueSectionOrThrow(currentSections, data.heading)
  await assertNoSectionPatchConflict(ctx, page, currentSection, data)
  return applySectionOp(page.content, currentSection, data)
}

const resolvePatchContent = async function resolvePatchContent(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: PatchWikiPageInput,
): Promise<string> {
  const currentContent = page.content
  if (data.op === 'append_to_page' || data.op === 'set_frontmatter') {
    await assertRevisionBelongsToPage(ctx.db, page.id, data.baseRevisionId)
    return data.op === 'append_to_page'
      ? appendToPageEnd(currentContent, data.text)
      : setWikiFrontmatterFields(currentContent, data.values)
  }
  return resolveSectionPatchContent(ctx, page, data)
}

/*
 * PROJ-810: append and set_frontmatter are recomputed from whatever the page holds
 * now, so when a concurrent write wins the guard they simply re-read and re-apply
 * (bounded). Section edits carry a caller-visible base, so they return the 409.
 */
const PATCH_RETRIES = 3

const patchWikiPageOnce = async function patchWikiPageOnce(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: PatchWikiPageInput,
): Promise<{ ok: boolean; url: string }> {
  await requireWikiWrite(ctx, page.projectId)
  const newContent = await resolvePatchContent(ctx, page, data)

  const now = currentEpochSeconds()
  const orm = drizzle(ctx.db, { schema })
  /*
   * PROJ-490: parse+validate frontmatter up front, same as updateWikiPage, so
   * invalid frontmatter (which a patch op cannot introduce on its own since it only
   * edits section bodies, but a malformed source page could already carry) throws
   * before the revision insert below — never a partial write.
   */
  const meta = parseWikiFrontmatter(newContent)

  /*
   * PROJ-511: same atomic-batch shape as updateWikiPage — content write, revision
   * snapshot, FTS mirror, and wiki_links reindex all in one ctx.db.batch() call.
   */
  const revisionStatement = buildWikiRevisionStatement(ctx, orm, { now, page, readSummary: () => data.summary })

  const setData = buildWikiPageUpdateSet(now, ctx.userId, { content: newContent, meta })
  const updateStatement = toD1Statement(
    ctx,
    orm.update(schema.wikiPages).set(setData).where(eq(schema.wikiPages.id, page.id)).toSQL(),
  )

  const ftsStatements = buildFtsReindexStatements(ctx, page.id, page.title, newContent, meta.tags)
  const linkStatements = await buildWikiLinksReindexStatements(ctx, orm, page.id, newContent)

  await batchGuarded(ctx, page, [revisionStatement, updateStatement, ...ftsStatements, ...linkStatements])

  await recordActivity(ctx, {
    entityType: 'wiki_page',
    entityId: page.id,
    action: 'updated',
    diff: buildWikiPageUpdateDiff({ content: newContent }),
  })

  /*
   * PROJ-493 (R11): meta is always reparsed from newContent above (patches only touch
   * section bodies, so template status can't itself change here, but the check stays
   * consistent with the other write paths).
   */
  if (!meta.isTemplate) {
    await notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: page.parentId,
      slug: page.slug,
      title: page.title,
      action: 'updated',
    })
  }

  return { ok: true, url: wikiPagePath(page.slug) }
}

export const patchWikiPage = async function patchWikiPage(
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Promise<{ ok: boolean; url: string }> {
  const parsed = PatchWikiPageInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { data } = parsed
  const retryable = data.op === 'append_to_page' || data.op === 'set_frontmatter'

  // oxlint-disable-next-line rules/no-for-loops -- Only append and frontmatter patches retry stale writes, with at most three attempts in total.
  for (let attempt = 0; ; attempt = Number.increment(attempt)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Resolve the ID or slug again after a stale write so the next attempt reads the current page.
    const page = await resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId)
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Await the guarded write inside this try so a stale rejection reaches the retry check and other failures propagate.
      return await patchWikiPageOnce(ctx, page, data)
    } catch (caughtError) {
      if (!(caughtError instanceof StaleWikiWriteError)) {
        throw caughtError
      }
      if (!retryable || Number.increment(attempt) >= PATCH_RETRIES) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Read the current revision after the terminal stale write to construct the structured 409 conflict.
        throw await staleConflict(ctx, page.id)
      }
    }
  }
}

/*
 * PROJ-491 (R9): the template picker — pages carrying frontmatter `template: true`,
 * visible to the caller. Deliberately not filtered by the search/staleness exclusion
 * above (this IS the discovery path templates are meant to be found through).
 */
export const listWikiTemplates = async function listWikiTemplates(
  ctx: ServiceCtx,
  input: unknown,
): Promise<WikiTemplateItem[]> {
  const parsed = ListWikiTemplatesInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { projectId } = parsed.data

  /*
   * PROJ-311: same as searchWiki/listStaleWikiPages — a project the caller can't
   * see returns nothing.
   */
  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) && !(await hasProjectAccess(ctx, projectId))) {
    return []
  }

  const rows = await Effect.runPromise(
    wikiData.listWikiTemplates(ctx.db, ctx.workspaceId, {
      ...parsed.data,
      visibility:
        Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) ? undefined : wikiReadVisibility(ctx),
    }),
  )
  return rows.map((row) => withWikiPageUrl(row))
}

const DEFAULT_WIKI_TEMPLATES: { slug: string; title: string; type: string; body: string }[] = [
  fieldsInOrder([
    ['slug', 'templates-runbook'],
    ['title', 'Runbook Template'],
    ['type', 'runbook'],
    [
      'body',
      [
        '# Runbook: [Title]',
        '',
        '## Purpose',
        '',
        'What this runbook is for and when to use it.',
        '',
        '## Preconditions',
        '',
        '-',
        '',
        '## Steps',
        '',
        '1.',
        '2.',
        '3.',
        '',
        '## Rollback',
        '',
        '## Verification',
        '',
      ].join('\n'),
    ],
  ]),
  fieldsInOrder([
    ['slug', 'templates-adr'],
    ['title', 'ADR Template'],
    ['type', 'adr'],
    [
      'body',
      [
        '# ADR NNNN: [Title]',
        '',
        '## Status',
        '',
        'Proposed',
        '',
        '## Context',
        '',
        '## Decision',
        '',
        '## Consequences',
        '',
      ].join('\n'),
    ],
  ]),
  fieldsInOrder([
    ['slug', 'templates-spec'],
    ['title', 'Spec Template'],
    ['type', 'spec'],
    [
      'body',
      [
        '# [Feature] Spec',
        '',
        '## Problem',
        '',
        '## Goals',
        '',
        '## Non-goals',
        '',
        '## Design',
        '',
        '## Open questions',
        '',
      ].join('\n'),
    ],
  ]),
]

/*
 * PROJ-491 (R9): seeds the built-in templates (runbook, adr, spec) for a newly created
 * workspace, under a "Templates" parent page (slugged "page-templates" — see
 * RESERVED_WIKI_SLUGS) — same content the 0047 migration backfills
 * for pre-existing workspaces (kept in sync by hand, same as seedDefaultTaskTypes/0016 for
 * task types). Authored as the workspace's creator (the only user guaranteed to exist yet).
 */
export const buildDefaultWikiTemplateStatements = function buildDefaultWikiTemplateStatements(
  db: D1Database,
  workspaceId: string,
  userId: string,
): D1PreparedStatement[] {
  const orm = drizzle(db, { schema })
  const now = currentEpochSeconds()

  const parentId = crypto.randomUUID()
  const insertTemplateParent = orm.insert(schema.wikiPages)
  const parentValues = fieldsInOrder([
    ['id', parentId],
    // PROJ-816
    ['searchRowid', newSearchRowid()],
    ['workspaceId', workspaceId],
    ['projectId', SQL_NULL],
    ['slug', 'page-templates'],
    ['title', 'Templates'],
    ['titleFold', foldWikiTitle('Templates')],
    ['content', ''],
    ['parentId', SQL_NULL],
    ['createdById', userId],
    ['updatedById', userId],
    ['createdAt', now],
    ['updatedAt', now],
  ])
  const statements: D1PreparedStatement[] = [
    prepareQuery(db, insertTemplateParent.values(parentValues).toSQL()),
    /*
     * PROJ-522: unlike the three templates below (search-excluded by is_template=0/1),
     * this parent page is a real browsable, non-template page — it needs the same
     * wiki_fts mirror row every other write path maintains (reindexWikiFts), or it's
     * invisible to search_wiki until someone happens to edit it.
     */
    db
      .prepare(
        `INSERT INTO wiki_fts (rowid, page_id, workspace_id, title, content, tags)
			 VALUES ((SELECT search_rowid FROM wiki_pages WHERE id = ?), ?, ?, ?, ?, ?)`,
      )
      .bind(parentId, parentId, workspaceId, 'Templates', '', ''),
  ]

  Iterable.forEach(DEFAULT_WIKI_TEMPLATES, (template) => {
    const content = `---\ntype: ${template.type}\nstatus: draft\ntemplate: true\n---\n${template.body}`
    const insertTemplate = orm.insert(schema.wikiPages)
    const templateValues = fieldsInOrder([
      ['id', crypto.randomUUID()],
      // PROJ-816
      ['searchRowid', newSearchRowid()],
      ['workspaceId', workspaceId],
      ['projectId', SQL_NULL],
      ['slug', template.slug],
      ['title', template.title],
      ['titleFold', foldWikiTitle(template.title)],
      ['content', content],
      ['parentId', parentId],
      ['createdById', userId],
      ['updatedById', userId],
      ['createdAt', now],
      ['updatedAt', now],
      ['type', template.type],
      ['status', 'draft'],
      ['isTemplate', true],
    ])
    statements.push(prepareQuery(db, insertTemplate.values(templateValues).toSQL()))
  })
  return statements
}

export const seedDefaultWikiTemplates = async function seedDefaultWikiTemplates(
  db: D1Database,
  workspaceId: string,
  userId: string,
): Promise<void> {
  await db.batch(buildDefaultWikiTemplateStatements(db, workspaceId, userId))
}

type WikiDescendantScope =
  | Readonly<{ kind: 'live'; workspaceId: string }>
  | Readonly<{ kind: 'trashBatch'; trashBatchId: string | null; workspaceId: string }>

const wikiDescendantCondition = function wikiDescendantCondition(scope: WikiDescendantScope): SQL | undefined {
  if (scope.kind === 'live') {
    return isNull(schema.wikiPages.deletedAt)
  }
  const { trashBatchId } = scope
  return Predicate.isNullish(trashBatchId) ? undefined : eq(schema.wikiPages.trashBatchId, trashBatchId)
}

// PROJ-238: read children breadth-first in chunks under D1's bind limit.
const walkWikiDescendants = async function walkWikiDescendants(
  db: D1Database,
  rootId: string,
  { condition, workspaceId }: Readonly<{ condition: SQL; workspaceId: string }>,
): Promise<string[]> {
  const orm = drizzle(db, { schema })
  const descendants: string[] = []
  let frontier = [rootId]
  while (Array.isArrayNonEmpty(frontier)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Read the children of the previous frontier and stop before issuing further queries or writes if a read fails.
    const children = await selectInChunks(orm, frontier, (chunk) =>
      orm
        .select({ id: schema.wikiPages.id })
        .from(schema.wikiPages)
        .where(
          and(inArray(schema.wikiPages.parentId, chunk), eq(schema.wikiPages.workspaceId, workspaceId), condition),
        ),
    )
    frontier = children.map((child) => child.id)
    descendants.push(...frontier)
  }
  return descendants
}

/*
 * PROJ-496: deletion visits live children and preserves each prior trash retention clock.
 * Restoration visits children in the root's exact trash batch. Independent deletions
 * can share a timestamp, so restoration uses the batch identifier.
 */
const collectDescendantIds = async function collectDescendantIds(
  db: D1Database,
  rootId: string,
  scope: WikiDescendantScope,
): Promise<string[]> {
  const condition = wikiDescendantCondition(scope)
  return Predicate.isNullish(condition)
    ? []
    : walkWikiDescendants(db, rootId, { condition, workspaceId: scope.workspaceId })
}

/*
 * PROJ-426: file attachments uploaded directly to a wiki page (entityType="wiki_page",
 * entityId=pageId) aren't covered by the FK cascade on linkedWikiPageId — that column is
 * only set for wiki_ref pointer attachments elsewhere that link to this page. Delete the
 * R2 objects before dropping the rows, mirroring mcp/files.ts's delete_attachment handler.
 * PROJ-865: R2 accepts up to 1,000 keys per delete() call — batch into arrays instead
 * of one subrequest per file. `workspace_id` is included on both the select and the two
 * deletes below: `attachments` has no other index that narrows a purge-scale scan, so an
 * unscoped query here was effectively `SCAN attachments` across every tenant.
 */
const deleteWikiPageAttachments = async function deleteWikiPageAttachments(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  pageIds: string[],
): Promise<void> {
  const fileAttachments = await orm
    .select({ r2Key: schema.attachments.r2Key })
    .from(schema.attachments)
    .where(
      and(
        eq(schema.attachments.workspaceId, ctx.workspaceId),
        eq(schema.attachments.entityType, 'wiki_page'),
        inArray(schema.attachments.entityId, pageIds),
        eq(schema.attachments.kind, 'file'),
      ),
    )
  const r2Keys = fileAttachments.map((attachment) => attachment.r2Key).filter(Boolean)
  await deleteR2Keys(ctx.r2, r2Keys)

  await orm
    .delete(schema.attachments)
    .where(
      and(
        eq(schema.attachments.workspaceId, ctx.workspaceId),
        eq(schema.attachments.entityType, 'wiki_page'),
        inArray(schema.attachments.entityId, pageIds),
      ),
    )

  /*
   * PROJ-407: mirror the migration's ON DELETE CASCADE at the app level too, since
   * D1 does not guarantee FK enforcement is on for every connection. wiki_ref pointer
   * rows have no R2 object (r2Key is "").
   */
  await orm
    .delete(schema.attachments)
    .where(
      and(eq(schema.attachments.workspaceId, ctx.workspaceId), inArray(schema.attachments.linkedWikiPageId, pageIds)),
    )
}

/*
 * PROJ-311: workspace-level pages need a workspace admin/owner; a project-scoped
 * page can also be deleted by someone with a project-admin grant.
 */
const requireWikiDelete = async function requireWikiDelete(ctx: ServiceCtx, projectId: string | null): Promise<void> {
  if (Predicate.isNullish(projectId)) {
    if (ctx.role !== 'admin' && ctx.role !== 'owner') {
      throw new ForbiddenError('Insufficient permissions')
    }
    return
  }
  if (!isWorkspaceAdmin(ctx.role) && (await effectiveProjectRole(ctx, projectId)) !== 'admin') {
    throw new ForbiddenError('Insufficient permissions')
  }
}

const SINGLE_WIKI_PAGE_DELETED = 1

/*
 * PROJ-496 (R14): deletes are now SOFT — this stamps deleted_at instead of removing
 * rows. Everything the pre-R14 hard delete used to clean up immediately (R2 attachment
 * objects, wiki_links, wiki_watchers, wiki_drafts, wiki_fts rows, wiki_redirects) now
 * waits for purgeExpiredWikiPages, 30 days later — see deleteWikiPageAttachments and
 * the other per-table helpers below, which purgeExpiredWikiPages calls directly.
 *
 * PROJ-509: resolved via resolvePageByIdOrSlug (id-or-slug + redirect fallback), same
 * as getWikiPage/updateWikiPage/getWikiBacklinks/listWikiRevisions/getWikiRevision —
 * a delete-by-old-slug-after-rename request resolves to the same page rather than
 * 404ing, for consistency across every other page-reference entry point.
 */
const trashWikiSubtree = async function trashWikiSubtree(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    page,
    now,
    deleteDiffBase,
  }: {
    page: Pick<
      Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
      'id' | 'slug' | 'title' | 'projectId' | 'parentId' | 'isTemplate'
    >
    now: number
    deleteDiffBase: { slug: string; title: string; projectId: string | null }
  },
): Promise<{ ok: boolean; deletedCount: number; linkedByCount: number }> {
  /*
   * PROJ-496: moves the WHOLE subtree to trash as a single unit — every id here gets
   * the same deleted_at AND trash_batch_id stamp, so undeleting the root later doesn't
   * leave descendants behind (undeleting a descendant independently is still possible,
   * see undeleteWikiPage's "orphan-in-trash" note). trash_batch_id (not deleted_at) is
   * what identifies batch membership in collectDescendantIds.
   */
  const descendantIds = await collectDescendantIds(ctx.db, page.id, { kind: 'live', workspaceId: ctx.workspaceId })
  const allIds = [page.id, ...descendantIds]
  const trashBatchId = crypto.randomUUID()
  /*
   * PROJ-485: read before the trash stamp — not that it would change (soft delete
   * doesn't touch wiki_links), but kept for parity with the pre-R14 read-before-write
   * ordering and because a future purge racing this call shouldn't matter either way.
   */
  const linkedByCount = await countBacklinkSources(ctx, allIds)
  if (!page.isTemplate) {
    await notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: page.parentId,
      slug: page.slug,
      title: page.title,
      action: 'deleted',
    })
  }
  /*
   * PROJ-493: subtree watchers rooted at/above the cascade root got the single
   * notification above, but someone watching one of the DESCENDANTS directly would
   * otherwise hear nothing at all about their page being trashed.
   */
  if (Array.isArrayNonEmpty(descendantIds)) {
    const descendants = await selectInChunks(orm, descendantIds, (chunk) =>
      orm
        .select(
          fieldsInOrder([
            ['id', schema.wikiPages.id],
            ['slug', schema.wikiPages.slug],
            ['title', schema.wikiPages.title],
            ['isTemplate', schema.wikiPages.isTemplate],
          ]),
        )
        .from(schema.wikiPages)
        .where(and(inArray(schema.wikiPages.id, chunk), eq(schema.wikiPages.workspaceId, ctx.workspaceId))),
    )
    await notifyCascadeDescendantWatchers(ctx, descendants)
  }
  await inChunks(allIds, async (chunk) => {
    await orm
      .update(schema.wikiPages)
      .set({ deletedAt: now, trashBatchId, version: sql`${schema.wikiPages.version} + 1` })
      .where(inArray(schema.wikiPages.id, chunk))
    return []
  })
  /*
   * PROJ-814: links keep pointing at a trashed page (reads already treat a trashed
   * target as broken/hidden), so restore brings them back intact; a new page with the
   * same title/slug may claim them meanwhile (buildResolveIncomingLinksStatement).
   */
  await recordActivity(ctx, {
    entityType: 'wiki_page',
    entityId: page.id,
    action: 'deleted',
    /*
     * PROJ-526: descendant ids so a list_wiki_changes poller can evict them from a
     * local mirror without a per-descendant activity row (which would make project
     * activity feeds noisier — see the ticket's rationale for this shape).
     */
    diff: {
      ...deleteDiffBase,
      cascade: true,
      deletedCount: allIds.length,
      deletedPageIds: allIds.slice(PREFIX_START_INDEX, MAX_DELETED_PAGE_IDS),
      deletedPageIdsTruncated: allIds.length > MAX_DELETED_PAGE_IDS,
    },
  })
  return fieldsInOrder([
    ['ok', true],
    ['deletedCount', allIds.length],
    ['linkedByCount', linkedByCount],
  ])
}

const trashSingleWikiPage = async function trashSingleWikiPage(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    page,
    now,
    deleteDiffBase,
  }: {
    page: Pick<
      Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
      'id' | 'slug' | 'title' | 'projectId' | 'parentId' | 'isTemplate'
    >
    now: number
    deleteDiffBase: { slug: string; title: string; projectId: string | null }
  },
): Promise<{ ok: boolean; deletedCount: number; linkedByCount: number }> {
  /*
   * PROJ-238: no FK constraint on parent_id, so a plain (non-cascade) trash would
   * otherwise leave children pointing at a parent that's no longer visible. Default
   * behavior is to promote them to the trashed page's own parent (which may be null,
   * i.e. the root) — unchanged by PROJ-496, this still runs against the LIVE children
   * (a child that's independently trashed keeps its own parent_id untouched, same as
   * the pre-R14 behavior for a hard-deleted child).
   */
  await orm
    .update(schema.wikiPages)
    .set({ parentId: page.parentId, version: sql`${schema.wikiPages.version} + 1` })
    .where(and(eq(schema.wikiPages.parentId, page.id), isNull(schema.wikiPages.deletedAt)))

  const linkedByCount = await countBacklinkSources(ctx, [page.id])
  if (!page.isTemplate) {
    await notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: page.parentId,
      slug: page.slug,
      title: page.title,
      action: 'deleted',
    })
  }
  await orm
    .update(schema.wikiPages)
    .set({
      deletedAt: now,
      trashBatchId: crypto.randomUUID(),
      version: sql`${schema.wikiPages.version} + 1`,
    })
    .where(eq(schema.wikiPages.id, page.id))
  await recordActivity(ctx, { entityType: 'wiki_page', entityId: page.id, action: 'deleted', diff: deleteDiffBase })
  return fieldsInOrder([
    ['ok', true],
    ['deletedCount', SINGLE_WIKI_PAGE_DELETED],
    ['linkedByCount', linkedByCount],
  ])
}

export const deleteWikiPage = async function deleteWikiPage(
  ctx: ServiceCtx,
  idOrSlug: string,
  options?: unknown,
): Promise<{ ok: boolean; deletedCount: number; linkedByCount: number }> {
  const idCheck = IdSchema.safeParse(idOrSlug)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(flattenError(idCheck.error).formErrors, {}))
  }
  const parsedOptions = DeleteWikiPageOptionsSchema.safeParse(options ?? {})
  if (!parsedOptions.success) {
    throw new ValidationError(flattenError(parsedOptions.error))
  }
  const { cascade } = parsedOptions.data

  const orm = drizzle(ctx.db, { schema })
  const resolved = await resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId)
  const page = fieldsInOrder([
    ['id', resolved.id],
    ['slug', resolved.slug],
    ['title', resolved.title],
    ['projectId', resolved.projectId],
    ['parentId', resolved.parentId],
    ['isTemplate', resolved.isTemplate],
  ])

  await requireWikiDelete(ctx, page.projectId)

  const now = currentEpochSeconds()
  /*
   * PROJ-493 (R11)/PROJ-496: slug/title/projectId are captured here (not re-read off
   * the row later) so list_wiki_changes can still report what a "deleted" event was
   * about even after the page drops out of every deleted_at IS NULL read path, and
   * still enforce the workspace-scoping/project-visibility invariant for it — see
   * wiki-watchers.ts#extractDeletedPageInfo.
   */
  const deleteDiffBase = fieldsInOrder([
    ['slug', page.slug],
    ['title', page.title],
    ['projectId', page.projectId],
  ])

  if (cascade) {
    return trashWikiSubtree(ctx, orm, { page, now, deleteDiffBase })
  }

  return trashSingleWikiPage(ctx, orm, { page, now, deleteDiffBase })
}

/*
 * PROJ-496 (R14): undelete a trashed page. Takes an ID only (not a slug) — a slug is
 * only unique among LIVE pages (0051_wiki_trash.sql's partial index), so more than one
 * trashed page can carry the same now-recycled slug; an id is the only unambiguous
 * reference once a page is in the trash. Same permission as deleteWikiPage (reversing a
 * delete needs the same authority as performing one).
 *
 * Design decisions (see PR description for the full reasoning):
 *   - Parent's trash state is NOT checked. Undeleting a page whose parent is still
 *     trashed (or was cascade-trashed alongside it) is allowed; the page shows up as a
 *     root in list/tree views until its parent is also undeleted — the same "orphan"
 *     rendering getWikiTree already does for any page whose parent isn't in the current
 *     result set (map.has() check), so this needs no special-casing there.
 *   - Slug reuse: every page in the restore batch (root AND every descendant) has its
 *     slug re-checked against LIVE pages only (assertSlugAvailable, which now filters
 *     deleted_at IS NULL) and rejected with a structured ConflictError naming the
 *     colliding slug if a new page has since taken it — the caller must rename the new
 *     page (or the page being undeleted, via update_wiki_page, which isn't possible
 *     until it's live again) to resolve the collision. No partial restore happens: the
 *     whole batch is checked before any row is updated.
 */
const assertRestoreSlugsAvailable = async function assertRestoreSlugsAvailable(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  { page, descendants }: { page: { id: string; slug: string }; descendants: { id: string; slug: string }[] },
): Promise<void> {
  await assertSlugAvailable(orm, ctx.workspaceId, page.slug, page.id)
  // oxlint-disable-next-line rules/no-for-loops -- Check descendant slugs in order before starting any restore writes.
  for (const descendant of descendants) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Stop at the first slug conflict before checking another descendant or restoring the batch.
    await assertSlugAvailable(orm, ctx.workspaceId, descendant.slug, descendant.id)
  }
}

const finalizeWikiPageRestore = async function finalizeWikiPageRestore(
  ctx: ServiceCtx,
  {
    page,
    descendantRows,
    restoredCount,
  }: {
    page: Pick<
      Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
      'id' | 'slug' | 'title' | 'projectId' | 'parentId' | 'isTemplate'
    >
    descendantRows: { id: string; slug: string; title: string; isTemplate: boolean }[]
    restoredCount: number
  },
): Promise<void> {
  await recordActivity(ctx, {
    entityType: 'wiki_page',
    entityId: page.id,
    action: 'updated',
    diff: fieldsInOrder([
      ['restored', true],
      ['slug', page.slug],
      ['title', page.title],
      ['projectId', page.projectId],
      ['restoredCount', restoredCount],
    ]),
  })
  if (!page.isTemplate) {
    await notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: page.parentId,
      slug: page.slug,
      title: page.title,
      action: 'updated',
    })
  }
  /*
   * PROJ-496 follow-up: mirrors deleteWikiPage's cascade branch notifying descendant
   * watchers on trash — without this, someone watching a descendant directly hears
   * about the delete but never a matching "restored" event on cascade undelete.
   */
  if (Array.isArrayNonEmpty(descendantRows)) {
    await notifyCascadeDescendantWatchers(ctx, descendantRows, 'updated')
  }
}

const loadTrashedWikiPage = async function loadTrashedWikiPage(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  id: string,
): Promise<
  Pick<
    typeof schema.wikiPages.$inferSelect,
    'id' | 'slug' | 'title' | 'projectId' | 'parentId' | 'isTemplate' | 'deletedAt' | 'trashBatchId'
  >
> {
  const page = await orm
    .select(
      fieldsInOrder([
        ['id', schema.wikiPages.id],
        ['slug', schema.wikiPages.slug],
        ['title', schema.wikiPages.title],
        ['projectId', schema.wikiPages.projectId],
        ['parentId', schema.wikiPages.parentId],
        ['isTemplate', schema.wikiPages.isTemplate],
        ['deletedAt', schema.wikiPages.deletedAt],
        ['trashBatchId', schema.wikiPages.trashBatchId],
      ]),
    )
    .from(schema.wikiPages)
    .where(and(eq(schema.wikiPages.id, id), eq(schema.wikiPages.workspaceId, ctx.workspaceId)))
    .get()
  if (!page) {
    throw new NotFoundError('Wiki page not found')
  }
  if (Predicate.isNullish(page.deletedAt)) {
    throw new ValidationError(validationIssues(['Page is not in the trash'], {}))
  }

  return page
}

const resolveRestoredWikiLinks = async function resolveRestoredWikiLinks(
  ctx: ServiceCtx,
  page: { id: string; title: string; slug: string },
  descendantRows: { id: string; title: string; slug: string }[],
): Promise<void> {
  /*
   * PROJ-814: every restored page (root and cascade-restored descendants) can be the
   * target other pages' still-unresolved links were waiting on — re-resolve for each.
   */
  // PROJ-818
  await healTitleFolds(ctx)
  await ctx.db.batch([
    buildResolveIncomingLinksStatement(
      ctx,
      fieldsInOrder([
        ['id', page.id],
        ['title', page.title],
        ['slug', page.slug],
      ]),
    ),
    ...descendantRows.map((descendant) =>
      buildResolveIncomingLinksStatement(
        ctx,
        fieldsInOrder([
          ['id', descendant.id],
          ['title', descendant.title],
          ['slug', descendant.slug],
        ]),
      ),
    ),
  ])
}

export const undeleteWikiPage = async function undeleteWikiPage(
  ctx: ServiceCtx,
  id: string,
): Promise<RestoredWikiPage> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(flattenError(idCheck.error).formErrors, {}))
  }

  const orm = drizzle(ctx.db, { schema })
  const page = await loadTrashedWikiPage(ctx, orm, id)

  await requireWikiDelete(ctx, page.projectId)

  /*
   * PROJ-496 follow-up: restore the whole cascade-trashed subtree, not just the root —
   * a page trashed via deleteWikiPage's cascade branch stamps every descendant with the
   * same trash_batch_id, so walking descendants that share that exact id recovers
   * exactly the batch that was trashed together (see collectDescendantIds).
   * Independently-trashed descendants (a different batch id) are left alone.
   */
  const descendantIds = await collectDescendantIds(
    ctx.db,
    page.id,
    fieldsInOrder([
      ['kind', 'trashBatch'],
      ['workspaceId', ctx.workspaceId],
      ['trashBatchId', page.trashBatchId],
    ]),
  )
  const allIds = [page.id, ...descendantIds]

  const descendantRows = Array.isArrayNonEmpty(descendantIds)
    ? await selectInChunks(orm, descendantIds, (chunk) =>
        orm
          .select(
            fieldsInOrder([
              ['id', schema.wikiPages.id],
              ['slug', schema.wikiPages.slug],
              ['title', schema.wikiPages.title],
              ['isTemplate', schema.wikiPages.isTemplate],
            ]),
          )
          .from(schema.wikiPages)
          .where(and(inArray(schema.wikiPages.id, chunk), eq(schema.wikiPages.workspaceId, ctx.workspaceId))),
      )
    : []

  /*
   * PROJ-496 follow-up: every id in the cascade batch must clear the slug check, not
   * just the root — the partial-unique slug index only enforces uniqueness among LIVE
   * pages, so a descendant's slug can have been taken by an unrelated new page while
   * the whole subtree sat in the trash. Checking only the root let that case fall
   * through to a raw SQLite constraint violation on the batch UPDATE below (a 500)
   * instead of the structured ConflictError the design here promises.
   */
  await assertRestoreSlugsAvailable(ctx, orm, { page, descendants: descendantRows })

  const now = currentEpochSeconds()
  await inChunks(allIds, async (chunk) => {
    await orm
      .update(schema.wikiPages)
      .set({
        deletedAt: SQL_NULL,
        trashBatchId: SQL_NULL,
        updatedAt: now,
        updatedById: ctx.userId,
        version: sql`${schema.wikiPages.version} + 1`,
      })
      .where(inArray(schema.wikiPages.id, chunk))
    return []
  })

  await resolveRestoredWikiLinks(ctx, page, descendantRows)

  /*
   * PROJ-496: recorded as "updated" (not a new activity/notification action) so it
   * slots into the existing typed action union (recordActivity, WikiChangeEvent,
   * notifyWikiWatchers) rather than widening it repo-wide for a single edge case — a
   * restore genuinely IS "this page changed state and is worth telling watchers about",
   * which is exactly what an "updated" event already means to every consumer.
   */
  await finalizeWikiPageRestore(ctx, { page, descendantRows, restoredCount: allIds.length })

  return fieldsInOrder([
    ['ok', true],
    ['id', page.id],
    ['slug', page.slug],
    ['url', wikiPagePath(page.slug)],
    ['restoredCount', allIds.length],
  ])
}

const MISSING_DELETION_TIMESTAMP = 0

/*
 * PROJ-496 (R14): trash listing, scoped the same way listWikiPages is — a project-scoped
 * trashed page is only listed for callers who could see that project (workspace admins
 * see everything).
 */
export const listWikiTrash = async function listWikiTrash(ctx: ServiceCtx, input: unknown): Promise<WikiTrashItem[]> {
  const parsed = ListWikiTrashInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { projectId } = parsed.data

  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) && !(await hasProjectAccess(ctx, projectId))) {
    return []
  }

  const rows = await Effect.runPromise(
    wikiData.listWikiTrash(ctx.db, ctx.workspaceId, {
      ...parsed.data,
      visibility:
        Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) ? undefined : wikiReadVisibility(ctx),
    }),
  )
  return rows.map((row) =>
    Object.assign(row, {
      // PROJ-496: purge is due 30 days after deletedAt — surfaced so a UI/agent can show
      // "N days left" without re-deriving the retention constant.
      purgeAfter: (row.deleted_at ?? MISSING_DELETION_TIMESTAMP) + WIKI_TRASH_RETENTION_SECONDS,
    }),
  )
}

/*
 * PROJ-496 (R14): permanently removes every page in this workspace that's been trashed
 * for at least WIKI_TRASH_RETENTION_SECONDS — R2 attachment objects, wiki_revisions,
 * wiki_links, wiki_watchers, wiki_drafts, wiki_fts rows, and wiki_redirects that were
 * left in place at (soft) delete time, plus a re-parent fixup for any live child left
 * pointing at a page in this batch. Owner/admin only, same as backfill_wiki_links —
 * this is a maintenance action over the whole workspace, not scoped to a single
 * project's grants. Also reachable via a daily Workers Cron Trigger (see the
 * `scheduled` handler in worker.ts, which iterates every workspace) in addition to the
 * manual REST/MCP call.
 * PROJ-865: default per-invocation page cap. A workspace with thousands of expired pages
 * would otherwise run this whole function (attachments, FTS, revisions, links, redirects —
 * roughly a dozen D1/R2 calls per page once chunked) unbounded in one cron tick; ~200 pages
 * keeps a single call's cost predictable and lets the cron's KV cursor (worker.ts) revisit
 * the same workspace on the next run for the remainder instead of moving on and starving it.
 */
export const WIKI_TRASH_PURGE_DEFAULT_PAGE_LIMIT = 200

const NO_WIKI_PAGES_PURGED = 0

const reparentChildrenOfPurgedPages = async function reparentChildrenOfPurgedPages(
  orm: ReturnType<typeof drizzle>,
  expired: { id: string; parentId: string | null }[],
): Promise<void> {
  const ids = expired.map((page) => page.id)
  const expiredSet = new Set(ids)
  const parentById = new Map(expired.map((expiredPage) => [expiredPage.id, expiredPage.parentId]))
  const resolveReparentTarget = (id: string): string | null => {
    let current = parentById.get(id) ?? null
    const seen = new Set<string>()
    while (Predicate.isNotNullish(current) && expiredSet.has(current) && !seen.has(current)) {
      seen.add(current)
      current = parentById.get(current) ?? null
    }
    return current
  }
  /*
   * PROJ-865: one UPDATE per (target, chunk) instead of one per purged page — pages
   * resolving to the same surviving ancestor (almost always the common case: most
   * purged batches share few distinct reparent targets) share a single statement, and
   * `inChunks` still caps each statement's bound `parent_id IN (...)` list at D1's limit.
   */
  const idsByTarget = new Map<string | null, string[]>()
  Iterable.forEach(ids, (id) => {
    const target = resolveReparentTarget(id)
    const group = idsByTarget.get(target)
    if (group) {
      group.push(id)
    } else {
      idsByTarget.set(target, [id])
    }
  })
  // oxlint-disable-next-line rules/no-for-loops -- Reparent each group to its surviving ancestor in order and stop before later groups on failure.
  for (const [target, purgedIds] of idsByTarget) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Finish all D1 chunks for this target before starting the next target or attachment cleanup.
    await inChunks(purgedIds, async (chunk) => {
      await orm
        .update(schema.wikiPages)
        .set({ parentId: target, version: sql`${schema.wikiPages.version} + 1` })
        .where(and(inArray(schema.wikiPages.parentId, chunk), isNull(schema.wikiPages.deletedAt)))
      return []
    })
  }
}

const purgeWikiPageRows = async function purgeWikiPageRows(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  ids: string[],
): Promise<void> {
  await inChunks(ids, async (chunk) => {
    await deleteWikiPageAttachments(ctx, orm, chunk)
    return []
  })
  /*
   * PROJ-814: re-point incoming links to another live match (else unresolve) BEFORE the
   * pages are deleted — once they're gone, ON DELETE SET NULL (where enforced) would
   * already have cleared target_page_id and there'd be nothing left to re-point.
   */
  await repointIncomingLinks(ctx, ids)
  // PROJ-816: before the pages go
  await deleteWikiFtsEntries(ctx, ids)
  await inChunks(ids, async (chunk) => {
    await orm.delete(schema.wikiRevisions).where(inArray(schema.wikiRevisions.pageId, chunk))
    return []
  })
  await inChunks(ids, async (chunk) => {
    await orm.delete(schema.wikiPages).where(inArray(schema.wikiPages.id, chunk))
    return []
  })
  await deleteWikiLinksForPages(ctx, ids)
  await deleteWikiWatchersForPages(ctx, ids)
  await deleteWikiDraftsForPages(ctx, ids)
  /*
   * PROJ-407-style defensive cleanup, same rationale as every other per-table helper
   * here: D1 doesn't guarantee FK enforcement on every connection, so wiki_redirects'
   * ON DELETE CASCADE on page_id is mirrored explicitly.
   */
  await inChunks(ids, async (chunk) => {
    await orm
      .delete(schema.wikiRedirects)
      .where(and(eq(schema.wikiRedirects.workspaceId, ctx.workspaceId), inArray(schema.wikiRedirects.pageId, chunk)))
    return []
  })
}

export const purgeExpiredWikiPages = async function purgeExpiredWikiPages(
  ctx: ServiceCtx,
  options: { limit?: number } = {},
): Promise<{ purgedCount: number; purgedIds: string[]; moreExpired: boolean }> {
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError('Insufficient permissions')
  }

  const limit = options.limit ?? WIKI_TRASH_PURGE_DEFAULT_PAGE_LIMIT
  const orm = drizzle(ctx.db, { schema })
  const cutoff = currentEpochSeconds() - WIKI_TRASH_RETENTION_SECONDS
  /*
   * PROJ-865: ORDER BY deleted_at (oldest-expired-first) + LIMIT bounds this call's work;
   * fetching limit+1 tells us whether more expired pages remain without a second COUNT
   * query. Oldest-first also means a workspace that's never been purged before works
   * through its backlog in FIFO order across repeated runs.
   */
  const expiredPlusOne = await orm
    .select({ id: schema.wikiPages.id, parentId: schema.wikiPages.parentId })
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        isNotNull(schema.wikiPages.deletedAt),
        lte(schema.wikiPages.deletedAt, cutoff),
      ),
    )
    .orderBy(asc(schema.wikiPages.deletedAt))
    .limit(Number.increment(limit))
  const moreExpired = expiredPlusOne.length > limit
  const expired = moreExpired ? expiredPlusOne.slice(PREFIX_START_INDEX, limit) : expiredPlusOne
  const ids = expired.map((expiredPage) => expiredPage.id)
  if (Array.isArrayEmpty(ids)) {
    return fieldsInOrder([
      ['purgedCount', NO_WIKI_PAGES_PURGED],
      ['purgedIds', Array.empty<string>()],
      ['moreExpired', false],
    ])
  }

  /*
   * PROJ-238/PROJ-496: a live child can end up pointing at a page that's about to be
   * purged — e.g. it was cascade-trashed alongside its parent, then undeleted on its
   * own while the parent stayed in the trash. parent_id has no FK, so without this
   * fixup a purge would leave it dangling. Walk each purged page's parent chain past
   * any other page that's ALSO being purged in this batch, mirroring deleteWikiPage's
   * re-parent-to-nearest-surviving-ancestor behavior.
   */
  await reparentChildrenOfPurgedPages(orm, expired)

  await purgeWikiPageRows(ctx, orm, ids)

  return fieldsInOrder([
    ['purgedCount', ids.length],
    ['purgedIds', ids],
    ['moreExpired', moreExpired],
  ])
}

export const getWikiTree = async function getWikiTree(ctx: ServiceCtx, input: unknown = {}): Promise<TreeNode[]> {
  const parsed = WikiTreeInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const rows = await Effect.runPromise(
    wikiData.listWikiTreeRows(ctx.db, ctx.workspaceId, {
      ...parsed.data,
      visibility: wikiReadVisibility(ctx),
    }),
  )
  const map = new Map<string, { node: TreeNode; parentId: string | null }>()
  Iterable.forEach(rows, (row) => {
    map.set(row.id, {
      parentId: row.parentId,
      node: fieldsInOrder([
        ['id', row.id],
        ['slug', row.slug],
        ['title', row.title],
        ['url', wikiPagePath(row.slug)],
        ['type', row.type],
        ['children', Array.empty<TreeNode>()],
      ]),
    })
  })

  const roots: TreeNode[] = []
  Iterable.forEach(map.values(), ({ node, parentId }) => {
    const parent = isNonEmptyText(parentId) ? map.get(parentId)?.node : undefined
    if (parent) {
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  })

  return roots
}

const readPageRevision = async function readPageRevision(
  ctx: ServiceCtx,
  pageId: string,
  revisionId: string,
): Promise<WikiRevisionRead> {
  const revision = await Effect.runPromise(wikiData.getWikiRevision(ctx.db, ctx.workspaceId, pageId, revisionId))
  if (!revision) {
    throw new NotFoundError('Revision not found')
  }

  return revision
}

/*
 * PROJ-509: resolves via resolvePageByIdOrSlug (id-or-slug + redirect fallback) so a
 * renamed page's old slug still resolves here, matching getWikiPage/updateWikiPage/
 * getWikiBacklinks instead of 404ing on the exact reference PROJ-484's optimistic-
 * locking workflow tells agents to fetch.
 */
export const listWikiRevisions = async function listWikiRevisions(
  ctx: ServiceCtx,
  idOrSlug: string,
): Promise<WikiRevisionList> {
  const page = await resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId)
  await assertWikiPageVisible(ctx, page.projectId)
  return Effect.runPromise(wikiData.listWikiRevisions(ctx.db, ctx.workspaceId, page.id))
}

// PROJ-509: same id-or-slug + redirect resolution as listWikiRevisions above.
export const getWikiRevision = async function getWikiRevision(
  ctx: ServiceCtx,
  idOrSlug: string,
  revisionId: string,
): Promise<WikiRevisionRead> {
  const page = await resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId)
  await assertWikiPageVisible(ctx, page.projectId)
  return readPageRevision(ctx, page.id, revisionId)
}

/*
 * PROJ-492 (R10): server-side unified diff between one revision (`revisionId`) and either
 * another revision or the page's current content (`against`, defaulting to "current").
 * Reuses buildUnifiedDiff (PROJ-484) — same format as update_wiki_page/patch_wiki_page's
 * conflict responses, so the UI/agent can render both with one diff renderer. Each
 * revision's own `content` column already IS the snapshot at that point in time (unlike
 * resolveBaseContent's off-by-one lookahead, which exists only to answer "what did the
 * caller actually have"), so both sides are read directly with no shifting.
 */
export const getWikiRevisionDiff = async function getWikiRevisionDiff(
  ctx: ServiceCtx,
  idOrSlug: string,
  revisionId: string,
  input: unknown,
): Promise<{ from: string; to: string; diff: string }> {
  const parsed = WikiRevisionDiffInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { against } = parsed.data

  const page = await resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId)
  await assertWikiPageVisible(ctx, page.projectId)
  const fromRevision = await readPageRevision(ctx, page.id, revisionId)
  const target = against === 'current' ? page : await readPageRevision(ctx, page.id, against)

  return fieldsInOrder([
    ['from', revisionId],
    ['to', against],
    ['diff', buildUnifiedDiff(fromRevision.content, target.content)],
  ])
}
