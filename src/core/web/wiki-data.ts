import { sql } from 'drizzle-orm'
import type { QueryWithTypings, SQL } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import type { Types } from 'effect'
import { Iterable, Effect, Schema, String, Predicate } from 'effect'

import { sanitizeFtsQuery } from '#commands/sql.ts'
import { readWikiDraftState } from '#commands/wiki-drafts.ts'
import { ApiError, ScopeError } from '#contracts/errors.ts'
import { HTTP_FORBIDDEN, HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import type { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'
import {
  Attachment,
  DraftState,
  ListItem,
  Page,
  Revision,
  SearchResult,
  StalePage,
  Template,
  Tree,
} from '#contracts/web-schemas/wiki.ts'
import { MAX_WIKI_TAG_COUNT, MAX_WIKI_TYPE_LENGTH } from '#contracts/wiki-limits.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { schema } from '#db'
import { listAttachments } from '#services/files.ts'
import * as wikiData from '#services/wiki.ts'
import type { WikiSeed } from '@/features/wiki/wiki-page-client.tsx'

import {
  dataError,
  listedProjectPredicate,
  requireDataDatabase,
  requireDataProject,
  requireDataWorkspace,
  visibleProjectPredicate,
} from './data-context.ts'
import type { RequestScope } from './scope.ts'
import { pageFreshness as freshness, readAuthorizedWikiPage } from './wiki-policy.ts'

type Seed = typeof WikiSeedDataSchema.Type
type WikiFields = Types.Mutable<Required<Omit<Seed, 'projects' | 'tree' | 'draftRevision'>>>
type WikiPageData = Types.Simplify<WikiFields & Pick<WikiSeed, 'projects' | 'tree'> & { draftRevision: string | null }>

const wikiFilterStatus = Schema.String.pipe(
  Schema.decodeTo(Schema.Literals(['draft', 'current', 'stale', 'deprecated'])),
)
const wikiFilterTags = Schema.mutable(Schema.Array(Schema.String).check(Schema.isMaxLength(MAX_WIKI_TAG_COUNT)))
const wikiFilterFields = {
  type: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(MAX_WIKI_TYPE_LENGTH))),
  status: Schema.optional(wikiFilterStatus),
  tags: Schema.optional(wikiFilterTags),
}

const decodeWikiFilters = Schema.decodeEffect(Schema.Struct(wikiFilterFields))
const decodeWikiPage = Schema.decodeEffect(Page)
const decodeWikiTree = Schema.decodeEffect(Tree)
const decodeWikiTemplates = Schema.decodeEffect(Schema.mutable(Schema.Array(Template)))
const decodeStaleWikiPages = Schema.decodeEffect(Schema.mutable(Schema.Array(StalePage)))
const decodeWikiListItems = Schema.decodeEffect(Schema.mutable(Schema.Array(ListItem)))
const decodeWikiSearchResults = Schema.decodeEffect(Schema.mutable(Schema.Array(SearchResult)))
const decodeWikiRevisions = Schema.decodeEffect(Schema.mutable(Schema.Array(Revision)))
const decodeWikiAttachments = Schema.decodeEffect(Schema.mutable(Schema.Array(Attachment)))
const decodeWikiDraftState = Schema.decodeEffect(DraftState)

const wikiRouteMode = function wikiRouteMode(url: URL): 'create' | 'edit' | 'read' {
  if (/\/wiki\/new\/?$/u.test(url.pathname) || String.isNonEmpty(url.searchParams.get('createTitle') ?? '')) {
    return 'create'
  }
  return /\/edit\/?$/u.test(url.pathname) ? 'edit' : 'read'
}

const wikiRouteInput = function wikiRouteInput(
  url: URL,
  slug: string | undefined,
): Pick<WikiSeed, 'slug' | 'filterType' | 'filterStatus' | 'filterTags' | 'searchQuery'> {
  return {
    slug: slug ?? url.searchParams.get('slug') ?? url.searchParams.get('id') ?? '',
    filterType: url.searchParams.get('type') ?? '',
    filterStatus: url.searchParams.get('status') ?? '',
    filterTags: url.searchParams.get('tags') ?? '',
    searchQuery: url.searchParams.get('q') ?? '',
  }
}

const readWikiFilters = function readWikiFilters({
  filterType,
  filterStatus,
  filterTags,
}: ReturnType<typeof wikiRouteInput>): Effect.Effect<Effect.Success<ReturnType<typeof decodeWikiFilters>>, ApiError> {
  return decodeWikiFilters({
    ...(filterType ? { type: filterType } : {}),
    ...(filterStatus ? { status: filterStatus } : {}),
    ...(filterTags
      ? {
          tags: filterTags
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean),
        }
      : {}),
  }).pipe(
    Effect.mapError(() => new ApiError({ kind: 'http', status: HTTP_BAD_REQUEST, message: 'Invalid wiki filters.' })),
  )
}

const wikiQueryVisibility = function wikiQueryVisibility(
  scope: RequestScope,
  workspaceId: string,
  projectId: string,
): Effect.Effect<{ search: QueryWithTypings; linkedWiki: QueryWithTypings | undefined }, ApiError | ScopeError> {
  return Effect.try({
    catch: (cause) => (cause instanceof ScopeError ? cause : dataError(cause)),
    try: () => {
      const search = listedProjectPredicate(scope, workspaceId, {
        column: sql`p.project_id`,
        selectedProjectId: projectId,
      })
      const linkedWiki = visibleProjectPredicate(scope, workspaceId, sql`w.project_id`)
      const dialect = new SQLiteSyncDialect()
      return {
        search: dialect.sqlToQuery(sql`(p.project_id IS NULL OR ${search})`),
        linkedWiki: linkedWiki ? dialect.sqlToQuery(sql`(w.project_id IS NULL OR ${linkedWiki})`) : undefined,
      }
    },
  })
}

const wikiTree = function wikiTree(
  treeRows: Effect.Success<ReturnType<typeof wikiData.listWikiTreeRows>>,
): WikiSeed['tree'] {
  const nodes = new Map<string, { node: WikiSeed['tree'][number]; parentId: string | null }>()
  Iterable.forEach(treeRows, (item) => {
    nodes.set(item.id, {
      parentId: item.parentId,
      node: {
        id: item.id,
        slug: item.slug,
        title: item.title,
        type: item.type,
        children: [],
      },
    })
  })
  const roots: WikiSeed['tree'] = []
  Iterable.forEach(nodes.values(), ({ node, parentId }) => {
    const parent =
      Predicate.isNotNullish(parentId) && String.isNonEmpty(parentId) ? nodes.get(parentId)?.node : undefined
    if (parent) {
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  })
  return roots
}

const wikiPageSnapshot = function wikiPageSnapshot(
  { db, workspace, page }: Effect.Success<ReturnType<typeof readAuthorizedWikiPage>>,
  now: number,
): Effect.Effect<WikiPageData['page'], ApiError> {
  return Effect.gen(function* () {
    const revisionId = yield* wikiData
      .getLatestWikiRevisionId(db, workspace.id, page.id)
      .pipe(Effect.mapError(dataError))
    return yield* decodeWikiPage({ ...page, revisionId, freshness: freshness(page, now) }).pipe(
      Effect.mapError(dataError),
    )
  })
}

const selectedWikiWorkspace = function selectedWikiWorkspace(
  scope: RequestScope,
  selected: RequestScope['selection'],
): Effect.Effect<ReturnType<typeof requireDataWorkspace>, ScopeError | ApiError> {
  if (selected.kind !== 'project' && selected.kind !== 'workspace') {
    return Effect.fail(new ScopeError(HTTP_FORBIDDEN, 'Select a workspace before opening the wiki.'))
  }
  return Effect.try({
    catch: (cause) => (cause instanceof ScopeError ? cause : dataError(cause)),
    try: () => requireDataWorkspace(scope, selected.workspace.id),
  })
}

const wikiPageVisibility = function wikiPageVisibility(
  scope: RequestScope,
  workspaceId: string,
  projectId: string,
): Effect.Effect<SQL, ApiError | ScopeError> {
  return Effect.try({
    catch: (cause) => (cause instanceof ScopeError ? cause : dataError(cause)),
    try: () => {
      if (projectId) {
        requireDataProject(scope, projectId, workspaceId)
      }
      const column = schema.wikiPages.projectId
      const predicate = listedProjectPredicate(scope, workspaceId, { column, selectedProjectId: projectId })
      return sql`(${column} IS NULL OR ${predicate})`
    },
  })
}

const readPersonalDraft = function readPersonalDraft(
  read: () => ReturnType<typeof readWikiDraftState>,
): Effect.Effect<{ state?: typeof DraftState.Type; status: 'ready' | 'failed' }> {
  return Effect.tryPromise({
    catch: dataError,
    try: read,
  }).pipe(
    Effect.flatMap(decodeWikiDraftState),
    Effect.mapError(dataError),
    Effect.map((state) => ({ state, status: 'ready' as const })),
    Effect.orElseSucceed(() => ({ state: undefined, status: 'failed' as const })),
  )
}

const searchWikiPages = function searchWikiPages(
  search: ReturnType<typeof wikiData.searchWiki>,
  now: number,
): Effect.Effect<WikiPageData['searchResults'], ApiError> {
  return search.pipe(
    Effect.map((rows) =>
      rows.map((item: wikiData.WikiSearchResult) => ({
        ...item,
        freshness: freshness(item, now),
      })),
    ),
    Effect.flatMap(decodeWikiSearchResults),
    Effect.mapError(dataError),
  )
}

const wikiProjectOptions = function wikiProjectOptions(
  projects: RequestScope['projects'],
  workspaceSlug: string,
  projectId: string,
): WikiPageData['projects'] {
  return projects
    .filter(
      (project) =>
        project.workspace_slug === workspaceSlug &&
        (Predicate.isNullish(project.archived_at) || project.id === projectId),
    )
    .map((project) => ({
      id: project.id,
      key: project.key,
      name: project.name,
      workspace_slug: project.workspace_slug,
    }))
}

interface WikiReadContext {
  workspaceId: string
  workspaceSlug: string
  db: ReturnType<typeof requireDataDatabase>
  route: ReturnType<typeof wikiRouteInput>
  projectId: string
  visibility: SQL
  now: number
  options: { projectId?: string; includeWorkspacePages?: boolean; visibility: SQL }
  filters: Effect.Success<ReturnType<typeof readWikiFilters>>
}
const wikiReadContext = function wikiReadContext(
  env: CoreEnvironment,
  scope: RequestScope,
  { url, slug }: { url: URL; slug?: string },
): Effect.Effect<WikiReadContext, ScopeError | ApiError> {
  return Effect.gen(function* () {
    const selected = scope.selection
    const { id: workspaceId, slug: workspaceSlug } = yield* selectedWikiWorkspace(scope, selected)
    const db = yield* Effect.try({ catch: dataError, try: () => requireDataDatabase(env.DB) })
    const route = wikiRouteInput(url, slug)
    const projectId =
      selected.kind === 'project' && url.searchParams.get('scope') !== 'workspace' ? selected.project.id : ''
    const visibility = yield* wikiPageVisibility(scope, workspaceId, projectId)
    const now = currentEpochSeconds()
    const options = {
      ...(projectId ? { projectId, includeWorkspacePages: true } : {}),
      visibility,
    }

    const filters = yield* readWikiFilters(route)
    return { workspaceId, workspaceSlug, db, route, projectId, visibility, now, options, filters }
  })
}
/**
 * The request owns authorization, presentation and rendering. Shared queries own only SQL.
 *
 * @param {CoreEnvironment} env The private Core bindings for the request.
 * @param {RequestScope} scope The request scope used to authorize Wiki reads.
 * @param {{ url: URL; slug?: string }} location The Wiki URL and optional route slug, which takes precedence over query selectors.
 * @returns {ReturnType<typeof loadWikiData>} An effect that loads the authorized Wiki page data and controls.
 */
export const loadWikiData = function loadWikiData(
  env: CoreEnvironment,
  scope: RequestScope,
  { url, slug }: { url: URL; slug?: string },
): Effect.Effect<WikiPageData, ApiError | ScopeError> {
  return Effect.gen(function* () {
    const { workspaceId, workspaceSlug, db, route, projectId, visibility, now, options, filters } =
      yield* wikiReadContext(env, scope, { url, slug })
    const page = route.slug
      ? yield* readAuthorizedWikiPage(db, scope, route.slug).pipe(
          Effect.flatMap((authorized) => wikiPageSnapshot(authorized, now)),
        )
      : undefined
    const treeRows = yield* wikiData.listWikiTreeRows(db, workspaceId, options).pipe(Effect.mapError(dataError))
    const ftsQuery = sanitizeFtsQuery(route.searchQuery)
    const rawVisibility = yield* wikiQueryVisibility(scope, workspaceId, projectId)
    const { draftResult, ...collections } = yield* Effect.all(
      {
        tree: decodeWikiTree(wikiTree(treeRows)).pipe(Effect.mapError(dataError)),
        templates: wikiData
          .listWikiTemplates(db, workspaceId, { visibility })
          .pipe(Effect.flatMap(decodeWikiTemplates), Effect.mapError(dataError)),
        stalePages: wikiData.listStaleWikiPages(db, workspaceId, { ...options, now, limit: 50, offset: 0 }).pipe(
          Effect.map((rows) => rows.map((item) => ({ ...item, freshness: freshness(item, now) }))),
          Effect.flatMap(decodeStaleWikiPages),
          Effect.mapError(dataError),
        ),
        filteredPages:
          route.filterType || route.filterStatus || route.filterTags
            ? wikiData
                .listWikiPages(db, workspaceId, { ...options, ...filters })
                .pipe(Effect.flatMap(decodeWikiListItems), Effect.mapError(dataError))
            : Effect.succeed([]),
        searchResults: route.searchQuery
          ? searchWikiPages(
              wikiData.searchWiki(db, workspaceId, {
                ...options,
                ...filters,
                ftsQuery,
                now,
                limit: 10,
                offset: 0,
                visibilitySql: rawVisibility.search,
              }),
              now,
            )
          : Effect.succeed([]),
        revisions: page
          ? wikiData
              .listWikiRevisions(db, workspaceId, page.id)
              .pipe(Effect.flatMap(decodeWikiRevisions), Effect.mapError(dataError))
          : Effect.succeed([]),
        attachments: page
          ? listAttachments(db, workspaceId, {
              entityType: 'wiki_page',
              entityId: page.id,
              // The owner page was authorized above. A wiki_ref target is checked separately.
              linkedWikiVisibility: rawVisibility.linkedWiki,
            }).pipe(Effect.flatMap(decodeWikiAttachments), Effect.mapError(dataError))
          : Effect.succeed([]),
        draftResult:
          page && scope.user.email !== 'public-viewer@projektor.local'
            ? readPersonalDraft(async () =>
                readWikiDraftState(db, { workspaceId, pageId: page.id, userId: scope.user.id }),
              )
            : Effect.succeed({ state: undefined, status: 'ready' as const }),
      },
      { concurrency: 4 },
    )
    return {
      // oxlint-disable-next-line unicorn/no-null -- The wiki index RPC includes a null page when no slug was requested.
      page: page ?? null,
      ...collections,
      // oxlint-disable-next-line unicorn/no-null -- The wiki RPC includes a null draft when no personal draft is available.
      draft: draftResult.state?.draft ?? null,
      // oxlint-disable-next-line unicorn/no-null -- The wiki RPC includes a null revision when no draft head is available.
      draftRevision: draftResult.state?.revision ?? null,
      draftStatus: draftResult.status,
      projects: wikiProjectOptions(scope.projects, workspaceSlug, projectId),
      workspaceSlug,
      projectId,
      ...route,
      createTitle: url.searchParams.get('createTitle') ?? '',
      mode: wikiRouteMode(url),
      publicViewer: scope.user.email === 'public-viewer@projektor.local',
    }
  })
}
