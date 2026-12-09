import { Array, Effect, Iterable, Predicate, Schema, String, identity } from 'effect'

import { decodeEffectWith, decodeOptionalEffectWith } from '#contracts/inputs/common.ts'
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
import type { WikiFreshness } from '#contracts/wiki-freshness.ts'
import type { SqlPredicate } from '#db/reylo.ts'
import * as wikiData from '#services/wiki.ts'

import { hasProjectAccess, visibleProjectOrWorkspacePredicate, visibleProjectSqlFragment } from './access.ts'
import { NotFoundError } from './errors.ts'
import { sanitizeFtsQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { wikiRowFreshness } from './wiki-freshness.ts'
import { backlinksForResolvedPage } from './wiki-links.ts'
import type { WikiBacklink } from './wiki-links.ts'
import { assertWikiPageVisible, findPageByIdOrSlug, resolvePageByIdOrSlug } from './wiki-page-resolve.ts'

const { buildUnifiedDiff } = wikiData

interface TreeNode {
  id: string
  slug: string
  title: string
  url: string
  type?: string
  children: TreeNode[]
}

type WikiPageListItem = Effect.Success<ReturnType<typeof wikiData.listWikiPages>>[number] & { url: string }

type WikiSearchItem = Effect.Success<ReturnType<typeof wikiData.searchWiki>>[number] & {
  freshness?: WikiFreshness
}

type WikiPageRead = NonNullable<Effect.Success<ReturnType<typeof wikiData.findWikiPage>>> & {
  revisionId?: string
  url: string
  freshness?: WikiFreshness
}

type StaleWikiPageItem = Effect.Success<ReturnType<typeof wikiData.listStaleWikiPages>>[number] & {
  url: string
  freshness?: WikiFreshness
}

type WikiTemplateItem = Effect.Success<ReturnType<typeof wikiData.listWikiTemplates>>[number] & { url: string }

type WikiRevisionList = Effect.Success<ReturnType<typeof wikiData.listWikiRevisions>>

type WikiRevisionRead = NonNullable<Effect.Success<ReturnType<typeof wikiData.getWikiRevision>>>

export const wikiReadVisibility = function wikiReadVisibility(ctx: ServiceCtx): SqlPredicate | undefined {
  return visibleProjectOrWorkspacePredicate(ctx, 'wiki_pages.project_id')
}

const decodeListPages = Schema.decodeUnknownResult(ListPagesInputSchema)
const decodeSearchWiki = Schema.decodeUnknownResult(SearchWikiInputSchema)
const decodeListStaleWikiPages = Schema.decodeUnknownResult(ListStaleWikiPagesInputSchema)
const decodeListWikiTemplates = Schema.decodeUnknownResult(ListWikiTemplatesInputSchema)
const decodeWikiTree = Schema.decodeUnknownResult(WikiTreeInputSchema)
const decodeWikiRevisionDiff = Schema.decodeUnknownResult(WikiRevisionDiffInputSchema)

export const listWikiPages = Effect.fn('listWikiPages')(function* (
  ctx: ServiceCtx,
  input?: unknown,
): Effect.fn.Return<WikiPageListItem[], unknown> {
  const { tags, ...rest } = yield* decodeOptionalEffectWith(decodeListPages, input)
  const rows = yield* wikiData.listWikiPages(ctx.db, ctx.workspaceId, {
    ...rest,
    ...(tags ? { tags: [...tags] } : undefined),
    visibility: wikiReadVisibility(ctx),
  })
  return rows.map((row) => withWikiPageUrl(row))
})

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
  const { tags, ...data } = yield* decodeEffectWith(decodeSearchWiki, input)
  const { query, projectId, includeWorkspacePages } = data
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
    ...data,
    ...(tags ? { tags: [...tags] } : undefined),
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
  return rows.map((row) => Object.assign(row, { freshness: wikiRowFreshness(row, now) }))
})

export const readWikiPage = Effect.fn('getWikiPage')(function* (
  ctx: ServiceCtx,
  slugOrId: string,
): Effect.fn.Return<WikiPageRead, unknown> {
  const page = yield* wikiData.findWikiPage(ctx.db, ctx.workspaceId, slugOrId)
  if (!page) {
    return yield* Effect.fail(new NotFoundError('Wiki page not found'))
  }
  yield* Effect.tryPromise({ catch: identity, try: async () => assertWikiPageVisible(ctx, page.project_id) })
  return {
    ...page,
    ...fieldsInOrder([
      ['revisionId', yield* wikiData.getLatestWikiRevisionId(ctx.db, ctx.workspaceId, page.id)],
      ['url', wikiPagePath(page.slug)],
      ['freshness', wikiRowFreshness(page)],
    ]),
  }
})

export const getWikiBacklinks = Effect.fn('getWikiBacklinks')(function* (
  ctx: ServiceCtx,
  slugOrId: string,
): Effect.fn.Return<WikiBacklink[], unknown> {
  const page = yield* Effect.promise(async () => findPageByIdOrSlug(ctx.db, slugOrId, ctx.workspaceId))
  if (!page) {
    return yield* Effect.fail(new NotFoundError('Wiki page not found'))
  }
  yield* Effect.tryPromise({ catch: identity, try: async () => assertWikiPageVisible(ctx, page.projectId) })
  return yield* Effect.tryPromise({ catch: identity, try: async () => backlinksForResolvedPage(ctx, { id: page.id }) })
})

export const listStaleWikiPages = Effect.fn('listStaleWikiPages')(function* (
  ctx: ServiceCtx,
  input?: unknown,
): Effect.fn.Return<StaleWikiPageItem[], unknown> {
  const data = yield* decodeOptionalEffectWith(decodeListStaleWikiPages, input)
  const { projectId, includeWorkspacePages } = data

  const restrictedProject = restrictedWikiProject(projectId, includeWorkspacePages)
  if (
    Predicate.isNotNullish(restrictedProject) &&
    !(yield* Effect.promise(async () => hasProjectAccess(ctx, restrictedProject)))
  ) {
    return []
  }

  const now = currentEpochSeconds()
  const rows = yield* wikiData.listStaleWikiPages(ctx.db, ctx.workspaceId, {
    ...data,
    now,
    visibility: Predicate.isNullish(restrictedProject) ? wikiReadVisibility(ctx) : undefined,
  })
  return rows.map((row) => Object.assign(withWikiPageUrl(row), { freshness: wikiRowFreshness(row, now) }))
})

export const listWikiTemplates = Effect.fn('listWikiTemplates')(function* (
  ctx: ServiceCtx,
  input?: unknown,
): Effect.fn.Return<WikiTemplateItem[], unknown> {
  const data = yield* decodeOptionalEffectWith(decodeListWikiTemplates, input)
  const { projectId } = data

  if (
    Predicate.isNotNullish(projectId) &&
    String.isNonEmpty(projectId) &&
    !(yield* Effect.promise(async () => hasProjectAccess(ctx, projectId)))
  ) {
    return []
  }

  const rows = yield* wikiData.listWikiTemplates(ctx.db, ctx.workspaceId, {
    ...data,
    visibility: Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId) ? undefined : wikiReadVisibility(ctx),
  })
  return rows.map((row) => withWikiPageUrl(row))
})

export const getWikiTree = Effect.fn('getWikiTree')(function* (
  ctx: ServiceCtx,
  input?: unknown,
): Effect.fn.Return<TreeNode[], unknown> {
  const data = yield* decodeOptionalEffectWith(decodeWikiTree, input)
  const rows = yield* wikiData.listWikiTreeRows(ctx.db, ctx.workspaceId, {
    ...data,
    visibility: wikiReadVisibility(ctx),
  })
  const map = new Map<string, { node: TreeNode; parentId: string | undefined }>()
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

export const listWikiRevisions = Effect.fn('listWikiRevisions')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
): Effect.fn.Return<WikiRevisionList, unknown> {
  const page = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId),
  })
  yield* Effect.tryPromise({ catch: identity, try: async () => assertWikiPageVisible(ctx, page.projectId) })
  return yield* wikiData.listWikiRevisions(ctx.db, ctx.workspaceId, page.id)
})

export const getWikiRevision = Effect.fn('getWikiRevision')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  revisionId: string,
): Effect.fn.Return<WikiRevisionRead, unknown> {
  const page = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId),
  })
  yield* Effect.tryPromise({ catch: identity, try: async () => assertWikiPageVisible(ctx, page.projectId) })
  return yield* readPageRevision(ctx, page.id, revisionId)
})

// oxlint-disable-next-line eslint/max-params -- The public RPC supplies context, page identity, revision identity, and diff options separately.
export const getWikiRevisionDiff = Effect.fn('getWikiRevisionDiff')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  revisionId: string,
  input: unknown,
): Effect.fn.Return<{ from: string; to: string; diff: string }, unknown> {
  const { against } = yield* decodeOptionalEffectWith(decodeWikiRevisionDiff, input)

  const page = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId),
  })
  yield* Effect.tryPromise({ catch: identity, try: async () => assertWikiPageVisible(ctx, page.projectId) })
  const fromRevision = yield* readPageRevision(ctx, page.id, revisionId)
  const target = against === 'current' ? page : yield* readPageRevision(ctx, page.id, against)

  return fieldsInOrder([
    ['from', revisionId],
    ['to', against],
    ['diff', buildUnifiedDiff(fromRevision.content, target.content)],
  ])
})
