import { and, eq, isNull } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { String, Array, Iterable, Predicate, Effect } from 'effect'
import type { Schema } from 'effect'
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
import { encodeWikiFreshness } from '#contracts/wiki-freshness.ts'
import type { WikiFreshnessWire } from '#contracts/wiki-freshness.ts'
import { drizzle, schema } from '#db'
import * as wikiData from '#services/wiki.ts'

import { hasProjectAccess, visibleProjectOrWorkspacePredicate, visibleProjectSqlFragment } from './access.ts'
import { NotFoundError, ValidationError } from './errors.ts'
import { sanitizeFtsQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { computeFreshness } from './wiki-freshness.ts'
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
  freshness: typeof WikiFreshnessWire.Type
}

type WikiPageRead = NonNullable<Effect.Success<ReturnType<typeof wikiData.findWikiPage>>> & {
  revisionId: string | null
  url: string
  freshness: typeof WikiFreshnessWire.Type
}

type StaleWikiPageItem = Effect.Success<ReturnType<typeof wikiData.listStaleWikiPages>>[number] & {
  url: string
  freshness: typeof WikiFreshnessWire.Type
}

type WikiTemplateItem = Effect.Success<ReturnType<typeof wikiData.listWikiTemplates>>[number] & { url: string }

type WikiRevisionList = Effect.Success<ReturnType<typeof wikiData.listWikiRevisions>>

type WikiRevisionRead = NonNullable<Effect.Success<ReturnType<typeof wikiData.getWikiRevision>>>
interface WikiFreshnessRow {
  status: string | null
  verified_at: number | null
  verify_interval: number | null
}
// The app composes its authorization policy, including workspace-level pages.
export const wikiReadVisibility = function wikiReadVisibility(ctx: ServiceCtx): SQL | undefined {
  return visibleProjectOrWorkspacePredicate(ctx, schema.wikiPages.projectId)
}

export const listWikiPages = Effect.fn('listWikiPages')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<WikiPageListItem[], unknown> {
  const parsed = ListPagesInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const rows = yield* wikiData.listWikiPages(ctx.db, ctx.workspaceId, {
    ...parsed.data,
    visibility: wikiReadVisibility(ctx),
  })
  return rows.map((row) => withWikiPageUrl(row))
})

const freshnessForWikiRow = function freshnessForWikiRow(
  row: WikiFreshnessRow,
  now?: number,
): ReturnType<typeof encodeWikiFreshness> {
  const metadata = fieldsInOrder([
    ['verifiedAt', row.verified_at ?? undefined],
    ['verifyInterval', row.verify_interval ?? undefined],
    ['status', row.status ?? undefined],
  ])
  return encodeWikiFreshness(computeFreshness(Predicate.isNullish(now) ? metadata : { ...metadata, now }))
}

const withWikiFreshness = <Row extends WikiFreshnessRow>(
  row: Row,
  now: number,
): Effect.Effect<Row & { freshness: typeof WikiFreshnessWire.Type }, Schema.SchemaError> =>
  freshnessForWikiRow(row, now).pipe(Effect.map((freshness) => ({ ...row, freshness })))

const restrictedWikiProject = function restrictedWikiProject(
  projectId: string | null | undefined,
  includeWorkspacePages: boolean | undefined,
): string | undefined {
  return Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) && includeWorkspacePages !== true
    ? projectId
    : undefined
}

export const searchWiki = Effect.fn('searchWiki')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<WikiSearchItem[], unknown> {
  const parsed = SearchWikiInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { query, projectId, includeWorkspacePages } = parsed.data
  const ftsQuery = sanitizeFtsQuery(query)
  if (!ftsQuery) {
    return []
  }
  const restrictedProject = restrictedWikiProject(projectId, includeWorkspacePages)
  if (
    Predicate.isNotNullish(restrictedProject) &&
    !(yield* Effect.promise(async () => hasProjectAccess(ctx, restrictedProject)))
  ) {
    return []
  }
  const now = currentEpochSeconds()
  const visible = Predicate.isNullish(restrictedProject) ? visibleProjectSqlFragment(ctx, 'p.project_id') : undefined
  const { db, workspaceId } = ctx
  const options = {
    ...parsed.data,
    ftsQuery,
    now,
    visibilitySql: visible
      ? fieldsInOrder([
          ['sql', `p.project_id IS NULL OR ${visible.sql}`],
          ['params', visible.params],
        ])
      : undefined,
  }
  const rows = yield* wikiData.searchWiki(db, workspaceId, options)
  return yield* Effect.forEach(rows, (row) => withWikiFreshness(row, now))
})

export const readWikiPage = Effect.fn('getWikiPage')(function* (
  ctx: ServiceCtx,
  slugOrId: string,
): Effect.fn.Return<WikiPageRead, unknown> {
  const page = yield* wikiData.findWikiPage(ctx.db, ctx.workspaceId, slugOrId)
  if (!page) {
    return yield* Effect.fail(new NotFoundError('Wiki page not found'))
  }
  yield* Effect.promise(async () => assertWikiPageVisible(ctx, page.project_id))
  return {
    ...page,
    /*
     * PROJ-809: the revision pointer for exactly this content — the value to send back
     * as baseRevisionId. Read with the page, so a save that lands between a caller's
     * read and a separate list_wiki_revisions call can't hand them a newer base.
     */
    ...fieldsInOrder([
      ['revisionId', yield* wikiData.getLatestWikiRevisionId(ctx.db, ctx.workspaceId, page.id)],
      ['url', wikiPagePath(page.slug)],
      // PROJ-489 (R7): computed/derived, not a stored column — surfaced for the page header.
      ['freshness', yield* freshnessForWikiRow(page)],
    ]),
  }
})

// Attachment writes await this read before inserting a reference to the visible page.
export const getWikiPage = async function getWikiPage(ctx: ServiceCtx, slugOrId: string): Promise<WikiPageRead> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Promise-based attachment commands await the complete authorized read before writing.
  return Effect.runPromise(readWikiPage(ctx, slugOrId))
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

export const listStaleWikiPages = Effect.fn('listStaleWikiPages')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<StaleWikiPageItem[], unknown> {
  const parsed = ListStaleWikiPagesInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId, includeWorkspacePages } = parsed.data

  // PROJ-311: same as searchWiki — querying a project the caller can't see returns nothing.
  const restrictedProject = restrictedWikiProject(projectId, includeWorkspacePages)
  if (
    Predicate.isNotNullish(restrictedProject) &&
    !(yield* Effect.promise(async () => hasProjectAccess(ctx, restrictedProject)))
  ) {
    return []
  }

  const now = currentEpochSeconds()
  const rows = yield* wikiData.listStaleWikiPages(ctx.db, ctx.workspaceId, {
    ...parsed.data,
    now,
    visibility: Predicate.isNullish(restrictedProject) ? wikiReadVisibility(ctx) : undefined,
  })
  return yield* Effect.forEach(rows, (row) => withWikiFreshness(withWikiPageUrl(row), now))
})

/*
 * PROJ-491 (R9): the template picker — pages carrying frontmatter `template: true`,
 * visible to the caller. Deliberately not filtered by the search/staleness exclusion
 * above (this IS the discovery path templates are meant to be found through).
 */
export const listWikiTemplates = Effect.fn('listWikiTemplates')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<WikiTemplateItem[], unknown> {
  const parsed = ListWikiTemplatesInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId } = parsed.data

  /*
   * PROJ-311: same as searchWiki/listStaleWikiPages — a project the caller can't
   * see returns nothing.
   */
  if (
    Predicate.isNotNullish(projectId) &&
    String.isNonEmpty(projectId) &&
    !(yield* Effect.promise(async () => hasProjectAccess(ctx, projectId)))
  ) {
    return []
  }

  const rows = yield* wikiData.listWikiTemplates(ctx.db, ctx.workspaceId, {
    ...parsed.data,
    visibility: Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) ? undefined : wikiReadVisibility(ctx),
  })
  return rows.map((row) => withWikiPageUrl(row))
})

export const getWikiTree = Effect.fn('getWikiTree')(function* (
  ctx: ServiceCtx,
  input: unknown = {},
): Effect.fn.Return<TreeNode[], unknown> {
  const parsed = WikiTreeInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const rows = yield* wikiData.listWikiTreeRows(ctx.db, ctx.workspaceId, {
    ...parsed.data,
    visibility: wikiReadVisibility(ctx),
  })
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
})

const readPageRevision = Effect.fn('readPageRevision')(function* (
  ctx: ServiceCtx,
  pageId: string,
  revisionId: string,
): Effect.fn.Return<WikiRevisionRead, unknown> {
  const revision = yield* wikiData.getWikiRevision(ctx.db, ctx.workspaceId, { pageId, id: revisionId })
  if (!revision) {
    return yield* Effect.fail(new NotFoundError('Revision not found'))
  }

  return revision
})

/*
 * PROJ-509: resolves via resolvePageByIdOrSlug (id-or-slug + redirect fallback) so a
 * renamed page's old slug still resolves here, matching getWikiPage/updateWikiPage/
 * getWikiBacklinks instead of 404ing on the exact reference PROJ-484's optimistic-
 * locking workflow tells agents to fetch.
 */
export const listWikiRevisions = Effect.fn('listWikiRevisions')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
): Effect.fn.Return<WikiRevisionList, unknown> {
  const page = yield* Effect.promise(async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId))
  yield* Effect.promise(async () => assertWikiPageVisible(ctx, page.projectId))
  return yield* wikiData.listWikiRevisions(ctx.db, ctx.workspaceId, page.id)
})

// PROJ-509: same id-or-slug + redirect resolution as listWikiRevisions above.
export const getWikiRevision = Effect.fn('getWikiRevision')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  revisionId: string,
): Effect.fn.Return<WikiRevisionRead, unknown> {
  const page = yield* Effect.promise(async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId))
  yield* Effect.promise(async () => assertWikiPageVisible(ctx, page.projectId))
  return yield* readPageRevision(ctx, page.id, revisionId)
})

/*
 * PROJ-492 (R10): server-side unified diff between one revision (`revisionId`) and either
 * another revision or the page's current content (`against`, defaulting to "current").
 * Reuses buildUnifiedDiff (PROJ-484) — same format as update_wiki_page/patch_wiki_page's
 * conflict responses, so the UI/agent can render both with one diff renderer. Each
 * revision's own `content` column already IS the snapshot at that point in time (unlike
 * resolveBaseContent's off-by-one lookahead, which exists only to answer "what did the
 * caller actually have"), so both sides are read directly with no shifting.
 */
// oxlint-disable-next-line eslint/max-params -- The public RPC supplies context, page identity, revision identity, and diff options separately.
export const getWikiRevisionDiff = Effect.fn('getWikiRevisionDiff')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  revisionId: string,
  input: unknown,
): Effect.fn.Return<{ from: string; to: string; diff: string }, unknown> {
  const parsed = WikiRevisionDiffInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { against } = parsed.data

  const page = yield* Effect.promise(async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId))
  yield* Effect.promise(async () => assertWikiPageVisible(ctx, page.projectId))
  const fromRevision = yield* readPageRevision(ctx, page.id, revisionId)
  const target = against === 'current' ? page : yield* readPageRevision(ctx, page.id, against)

  return fieldsInOrder([
    ['from', revisionId],
    ['to', against],
    ['diff', buildUnifiedDiff(fromRevision.content, target.content)],
  ])
})
