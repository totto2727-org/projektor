import { and, eq, isNull, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { String, Array, Iterable, Predicate, Effect } from 'effect'
import { flattenError } from 'zod'

import {
  ListPagesInputSchema,
  ListStaleWikiPagesInputSchema,
  ListWikiTemplatesInputSchema,
  SearchWikiInputSchema,
  WikiRevisionDiffInputSchema,
  WikiTreeInputSchema,
} from '#contracts/inputs/wiki.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath, withWikiPageUrl } from '#contracts/urls.ts'
import { drizzle, schema } from '#db'
import * as wikiData from '#services/wiki.ts'

import { hasProjectAccess, visibleProjectPredicate, visibleProjectSqlFragment } from './access.ts'
import { NotFoundError, ValidationError } from './errors.ts'
import { sanitizeFtsQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { computeFreshness } from './wiki-freshness.ts'
import type { ComputeFreshnessInput, WikiFreshness } from './wiki-freshness.ts'
import { backlinksForResolvedPage } from './wiki-links.ts'
import type { WikiBacklink } from './wiki-links.ts'
import { idFirst, idOrSlugMatch } from './wiki-lookup.ts'
import { assertWikiPageVisible, resolvePageByIdOrSlug, resolveWikiPageByRedirect } from './wiki-page-resolve.ts'

const { buildUnifiedDiff } = wikiData

interface TreeNode {
  id: string
  slug: string
  title: string
  url: string
  type: string | null
  children: TreeNode[]
}

type WikiPageListItem = Effect.Success<ReturnType<typeof wikiData.listWikiPages>>[number] & { url: string }

type WikiSearchItem = Effect.Success<ReturnType<typeof wikiData.searchWiki>>[number] & {
  freshness: WikiFreshness | null
}

type WikiPageRead = NonNullable<Effect.Success<ReturnType<typeof wikiData.findWikiPage>>> & {
  revisionId: string | null
  url: string
  freshness: WikiFreshness | null
}

type StaleWikiPageItem = Effect.Success<ReturnType<typeof wikiData.listStaleWikiPages>>[number] & {
  url: string
  freshness: WikiFreshness | null
}

type WikiTemplateItem = Effect.Success<ReturnType<typeof wikiData.listWikiTemplates>>[number] & { url: string }

type WikiRevisionList = Effect.Success<ReturnType<typeof wikiData.listWikiRevisions>>

type WikiRevisionRead = NonNullable<Effect.Success<ReturnType<typeof wikiData.getWikiRevision>>>
interface WikiFreshnessRow {
  status: ComputeFreshnessInput['status']
  verified_at: ComputeFreshnessInput['verifiedAt']
  verify_interval: ComputeFreshnessInput['verifyInterval']
}
// The app composes its authorization policy, including workspace-level pages.
export const wikiReadVisibility = function wikiReadVisibility(ctx: ServiceCtx): SQL | undefined {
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

const restrictedWikiProject = function restrictedWikiProject(
  projectId: string | null | undefined,
  includeWorkspacePages: boolean | undefined,
): string | undefined {
  return Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) && includeWorkspacePages !== true
    ? projectId
    : undefined
}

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
  const restrictedProject = restrictedWikiProject(projectId, includeWorkspacePages)
  if (Predicate.isNotNullish(restrictedProject) && !(await hasProjectAccess(ctx, restrictedProject))) {
    return []
  }
  const now = currentEpochSeconds()
  const visible = Predicate.isNullish(restrictedProject) ? visibleProjectSqlFragment(ctx, 'p.project_id') : undefined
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
  return await Effect.runPromise(
    Effect.gen(function* () {
      const page = yield* wikiData.findWikiPage(ctx.db, ctx.workspaceId, slugOrId)
      if (!page) {
        return yield* Effect.fail(new NotFoundError('Wiki page not found'))
      }
      yield* Effect.tryPromise({
        try: () => assertWikiPageVisible(ctx, page.project_id),
        catch: (cause) => cause,
      })
      const revisionId = yield* wikiData.getLatestWikiRevisionId(ctx.db, ctx.workspaceId, page.id)
      return {
        ...page,
        /*
         * PROJ-809: the revision pointer for exactly this content — the value to send back
         * as baseRevisionId. Read with the page, so a save that lands between a caller's
         * read and a separate list_wiki_revisions call can't hand them a newer base.
         */
        ...fieldsInOrder([
          ['revisionId', revisionId],
          ['url', wikiPagePath(page.slug)],
          // PROJ-489 (R7): computed/derived, not a stored column — surfaced for the page header.
          ['freshness', freshnessForWikiRow(page)],
        ]),
      }
    }),
  )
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
  const restrictedProject = restrictedWikiProject(projectId, includeWorkspacePages)
  if (Predicate.isNotNullish(restrictedProject) && !(await hasProjectAccess(ctx, restrictedProject))) {
    return []
  }

  const now = currentEpochSeconds()
  const rows = await Effect.runPromise(
    wikiData.listStaleWikiPages(ctx.db, ctx.workspaceId, {
      ...parsed.data,
      now,
      visibility: Predicate.isNullish(restrictedProject) ? wikiReadVisibility(ctx) : undefined,
    }),
  )
  return rows.map((row) => withWikiFreshness(withWikiPageUrl(row), now))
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
