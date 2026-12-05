import { String, Predicate, Iterable, Effect, Option, Schema } from 'effect'
import type { ReactElement } from 'react'

import { HTTP_BAD_REQUEST, HTTP_BAD_GATEWAY, HTTP_UNPROCESSABLE_CONTENT } from '#contracts/http-status.ts'
import { hasSingleItem } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { ReviewFilterSchema } from '#contracts/review-targets.ts'
import type { ReviewFilter } from '#contracts/review-targets.ts'
import { AGGREGATE_PAGE_SIZE, MAX_AGGREGATE_ISSUES } from '#contracts/web-limits.ts'
import type { IssuePage } from '#contracts/web-schemas/issues.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { renderMarkdownEffect } from '@/components/markdown/effect.ts'
import type { RequestServices } from '@/request.ts'
import { checkedPageRead, requireDataProject, requireDataWorkspace } from '@/server/data-context.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'

import { buildFilterQueryParams } from './components/issue-list-helpers.ts'
import {
  readDataAttachments,
  readDataComments,
  readDataLinks,
  readDataIssue,
  readDataIssuePage,
  readIssueLookups,
  readIssueMembers,
  readSprint,
  readSprints,
  searchDataIssues,
} from './data.ts'
import { DEFAULT_ISSUE_LIST_PAGE_SIZE, issueListQuery } from './query.ts'
import { EpicsPage } from './views/epics-page.tsx'
import type { EpicsInitialData } from './views/epics-page.tsx'
import { IssueDetailPage } from './views/issue-detail-page.tsx'
import type { IssueDetailInitialData } from './views/issue-detail-page.tsx'
import { IssuesPage } from './views/issues-page.tsx'
import type { IssuesInitialData } from './views/issues-page.tsx'
import { MyIssuesPage } from './views/my-issues-page.tsx'
import type { MyIssuesInitialData, ScopedIssue } from './views/my-issues-page.tsx'

export type IssuesLoaderData = Readonly<{
  workspaceSlug: string
  initialData: IssuesInitialData
}>
type IssueLoaderData = Readonly<{
  scope: RequestScope
  workspaceSlug: string
  initialData: IssueDetailInitialData
}>
type EpicsLoaderData = Readonly<{
  workspaceSlug: string
  initialData: EpicsInitialData
}>
const decodeReviewFilter = Schema.decodeEffect(Schema.String.pipe(Schema.decodeTo(ReviewFilterSchema)))
const MIN_ISSUE_ROUTE_NUMBER = 1
const IssueRouteNumber = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d+$/u)),
  Schema.decodeTo(Schema.NumberFromString),
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(MIN_ISSUE_ROUTE_NUMBER)),
)
const decodeIssueRouteNumber = Schema.decodeOption(IssueRouteNumber)

const CONCURRENCY = 4
type ReadFailure = ApiError | ScopeError

const workspaceSelection = function workspaceSelection(
  scope: RequestScope,
): RequestScope['workspaces'][number] | undefined {
  return scope.selection.kind === 'project' || scope.selection.kind === 'workspace'
    ? scope.selection.workspace
    : undefined
}
const selectedProject = function selectedProject(scope: RequestScope): RequestScope['projects'][number] | undefined {
  return scope.selection.kind === 'project' ? scope.selection.project : undefined
}

// oxlint-disable-next-line eslint/max-params -- URL filters, available projects, type catalog and selected project are distinct query inputs.
export const filteredIssueQuery = function filteredIssueQuery(
  url: URL,
  projects: RequestScope['projects'],
  taskTypes: Readonly<{ id: string; key: string }[]>,
  project: ReturnType<typeof selectedProject>,
): URLSearchParams {
  const queryParams = url.searchParams
  const readDateField = (): 'completed' | 'updated' | '' => {
    if (queryParams.get('dateField') === 'completed') {
      return 'completed'
    }
    return queryParams.get('dateField') === 'updated' ? 'updated' : ''
  }
  const query = buildFilterQueryParams(
    {
      filterStatuses: (queryParams.get('status') ?? '').split(',').filter(Boolean),
      filterPriorities: (queryParams.get('priority') ?? '').split(',').filter(Boolean),
      filterProject: project?.key ?? '',
      filterType: queryParams.get('type') ?? '',
      filterEpicId: queryParams.get('epic') ?? '',
      filterSprintId: queryParams.get('sprintId') ?? '',
      hideEpics: queryParams.get('hideEpics') === '1',
      filterDateField: readDateField(),
      filterDateFrom: queryParams.get('dateFrom') ?? '',
      filterDateTo: queryParams.get('dateTo') ?? '',
    },
    projects,
    [...taskTypes],
  )
  Iterable.forEach(['cursor', 'limit', 'assignee', 'parentId', 'noParent', 'typeId', 'review'], (key) => {
    if (queryParams.has(key)) {
      query.set(key, queryParams.get(key) ?? '')
    }
  })
  if (!query.has('limit')) {
    query.set('limit', globalThis.String(DEFAULT_ISSUE_LIST_PAGE_SIZE))
  }
  return query
}

const withWorkspaceSlug = <Row extends { id: string }>(issue: Row, slug: string): Row & { workspaceSlug: string } => ({
  ...issue,
  workspaceSlug: slug,
})

const configureIssueViewQuery = function configureIssueViewQuery(
  url: URL,
  query: URLSearchParams,
): 'board' | 'backlog' | 'list' {
  const requestedView = url.searchParams.get('view')
  if (requestedView === 'board' || requestedView === 'backlog') {
    query.set('limit', '100')
    query.delete('cursor')
    return requestedView
  }
  return 'list'
}

const epicIssueQuery = function epicIssueQuery(
  epicType: Readonly<{ id: string }> | undefined,
  project: ReturnType<typeof selectedProject>,
): URLSearchParams {
  const query = new URLSearchParams({ typeId: epicType?.id ?? '', limit: '100' })
  if (project) {
    query.set('project', project.id)
  }
  return query
}

const allPages = function allPages(
  scope: RequestScope,
  workspaceId: string,
  initialQuery: URLSearchParams,
): Effect.Effect<IssuePage, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    const query = new URLSearchParams(initialQuery)
    query.set('limit', globalThis.String(AGGREGATE_PAGE_SIZE))
    const page = yield* readDataIssuePage(workspaceId, query)
    const items = [...page.items]
    // oxlint-disable-next-line rules/no-let -- The cursor advances only after each fetched page and repeat check.
    let cursor = page.nextCursor
    const seen = new Set<string>()
    while (Predicate.isNotNullish(cursor)) {
      if (items.length >= MAX_AGGREGATE_ISSUES) {
        return yield* new ApiError({
          kind: 'request',
          status: HTTP_UNPROCESSABLE_CONTENT,
          message: `This view supports at most ${MAX_AGGREGATE_ISSUES} issues. Narrow the filters or use the paginated list.`,
        })
      }
      if (seen.has(globalThis.String(cursor))) {
        return yield* new ApiError({
          kind: 'schema',
          status: HTTP_BAD_GATEWAY,
          message: 'The data query returned a repeated issue cursor.',
        })
      }
      seen.add(globalThis.String(cursor))
      const qs = new URLSearchParams(query)
      qs.set('cursor', globalThis.String(cursor))
      const next = yield* readDataIssuePage(workspaceId, qs)
      items.push(...next.items)
      cursor = next.nextCursor
    }
    const workspace = yield* checkedPageRead(() => requireDataWorkspace(scope, workspaceId))
    return {
      ...page,
      items: items.map((entry) => withWorkspaceSlug(entry, workspace.slug)),
      nextCursor: cursor,
    }
  })
}
const lookups = function lookups(scope: RequestScope, workspaceId: string): ReturnType<typeof readIssueLookups> {
  return Effect.gen(function* () {
    yield* checkedPageRead(() => requireDataWorkspace(scope, workspaceId))
    return yield* readIssueLookups(workspaceId)
  })
}
const readReviewFilter = function readReviewFilter(url: URL): Effect.Effect<ReviewFilter | undefined, ScopeError> {
  return Effect.gen(function* () {
    const reviewParam = url.searchParams.get('review')
    return Predicate.isNotNullish(reviewParam)
      ? yield* decodeReviewFilter(reviewParam).pipe(
          Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Invalid review filter.')),
        )
      : undefined
  })
}

export const loadIssues = function loadIssues(
  scope: RequestScope,
  url: URL,
): Effect.Effect<IssuesLoaderData | undefined, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    const workspace = workspaceSelection(scope)
    if (!workspace) {
      return workspace
    }
    yield* checkedPageRead(() => requireDataWorkspace(scope, workspace.id))
    const workspaceSlug = workspace.slug
    const project = selectedProject(scope)
    const projects = scope.projects.filter((entry) => entry.workspace_id === workspace.id)
    if (project) {
      yield* checkedPageRead(() => requireDataProject(scope, project.id, workspace.id))
    }
    const { statuses, taskTypes } = yield* lookups(scope, workspace.id)
    const review = yield* readReviewFilter(url)
    const query = filteredIssueQuery(url, projects, taskTypes, project)
    const epicType = taskTypes.find((entry) => entry.key === 'epic')
    const view = configureIssueViewQuery(url, query)
    const epicQuery = epicIssueQuery(epicType, project)
    const sprintId = url.searchParams.get('sprintId')
    const searchTerm = url.searchParams.get('q') ?? ''
    const { page, epics, sprints, sprintDetail, search } = yield* Effect.all(
      {
        page: view === 'list' ? readDataIssuePage(workspace.id, query) : allPages(scope, workspace.id, query),
        epics: epicType ? allPages(scope, workspace.id, epicQuery) : Effect.succeed({ items: [] }),
        sprints: project ? readSprints(workspace.id, project.id) : Effect.succeed([]),
        sprintDetail:
          Predicate.isNotNullish(sprintId) && String.isNonEmpty(sprintId)
            ? readSprint(workspace.id, sprintId)
            : Effect.void,
        search: searchTerm
          ? searchDataIssues(workspace.id, searchTerm, { projectId: project?.id, review })
          : Effect.void,
      },
      { concurrency: CONCURRENCY },
    )
    return {
      workspaceSlug,
      initialData: {
        currentUserId: scope.user.id,
        view,
        page: { ...page, items: page.items.map((entry) => withWorkspaceSlug(entry, workspaceSlug)) },
        statuses,
        taskTypes,
        // oxlint-disable-next-line unicorn/no-null -- The workspace-wide Issue list serializes a nullable project key.
        project: project ?? null,
        projects,
        epics: epics.items,
        sprints: [...sprints],
        // oxlint-disable-next-line unicorn/no-null -- Issue list hydration includes sprintDetail when no sprint is selected.
        sprintDetail: sprintDetail ?? null,
        search: {
          query: searchTerm,
          // oxlint-disable-next-line unicorn/no-null -- A null search result distinguishes an unrequested search from an empty results list.
          results: search?.map((entry) => withWorkspaceSlug(entry, workspaceSlug)) ?? null,
        },
      },
    }
  })
}
export const renderIssues = function renderIssues(
  scope: RequestScope,
  url: URL,
): Effect.Effect<ReactElement, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    const data = yield* loadIssues(scope, url)
    return (
      <IssuesPage
        scope={scope}
        // oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- The route reflects this request's pathname and search.
        route={{ pathname: url.pathname, search: url.search }}
        workspaceSlug={data?.workspaceSlug ?? ''}
        // oxlint-disable-next-line unicorn/no-null -- The client page receives an explicit null initialData when the loader has no page.
        initialData={data?.initialData ?? null}
      />
    )
  })
}
type IssueRouteParams = Readonly<Record<string, string | undefined>>
const issueIdentifier = function issueIdentifier(
  url: URL,
  scope: RequestScope,
  params: IssueRouteParams,
): string | undefined {
  const id = url.searchParams.get('id')
  if (Predicate.isNotNullish(id) && String.isNonEmpty(id)) {
    return id
  }
  if (!isNonEmptyText(params.issueNumber) || !isNonEmptyText(params.projectSlug)) {
    return undefined
  }
  const project = selectedProject(scope)
  if (
    !project ||
    (params.projectSlug !== project.slug && params.projectSlug.toLowerCase() !== project.key.toLowerCase())
  ) {
    return undefined
  }
  const number = decodeIssueRouteNumber(params.issueNumber)
  if (Option.isNone(number)) {
    throw new ScopeError(HTTP_BAD_REQUEST, 'The issue reference is not valid.')
  }
  return `${project.key}-${number.value}`
}
export const loadIssue = function loadIssue(
  scope: RequestScope,
  url: URL,
  params: IssueRouteParams = {},
): Effect.Effect<IssueLoaderData | undefined, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    const identifier = yield* checkedPageRead(() => issueIdentifier(url, scope, params))
    if (Predicate.isNullish(identifier)) {
      return identifier
    }
    const hint = url.searchParams.get('workspace')
    const workspace =
      Predicate.isNotNullish(hint) && String.isNonEmpty(hint)
        ? scope.workspaces.find((entry) => entry.slug === hint)
        : (workspaceSelection(scope) ?? (hasSingleItem(scope.workspaces) ? scope.workspaces[0] : undefined))
    if (!workspace) {
      return workspace
    }
    const workspaceSlug = workspace.slug
    const issue = yield* readDataIssue(workspace.id, identifier)
    const project = yield* checkedPageRead(() => requireDataProject(scope, issue.project_id ?? '', workspace.id))
    const detailScope: RequestScope = {
      ...scope,
      selection: { kind: 'project', workspace, project },
    }
    const { comments, links, attachments, metadata, members, parent, children } = yield* Effect.all(
      {
        comments: readDataComments(workspace.id, issue.id),
        links: readDataLinks(workspace.id, issue.id),
        attachments: readDataAttachments(workspace.id, issue.id),
        metadata: lookups(scope, workspace.id),
        members: readIssueMembers(workspace.id),
        parent: isNonEmptyText(issue.parent_id) ? readDataIssue(workspace.id, issue.parent_id) : Effect.void,
        children:
          issue.type_key === 'epic'
            ? allPages(scope, workspace.id, new URLSearchParams({ parentId: issue.id, limit: '100' }))
            : Effect.succeed({ items: [] }),
      },
      { concurrency: CONCURRENCY },
    )
    return {
      scope: detailScope,
      workspaceSlug,
      initialData: {
        issue: {
          ...issue,
          workspaceSlug,
          renderedBody: yield* renderMarkdownEffect(issue.body ?? '').pipe(
            Effect.mapError(
              () =>
                new ApiError({
                  kind: 'schema',
                  status: HTTP_BAD_GATEWAY,
                  message: 'The issue Markdown could not be rendered.',
                }),
            ),
          ),
        },
        comments: yield* Effect.all(
          comments.map((comment) =>
            renderMarkdownEffect(comment.body).pipe(
              Effect.map((renderedBody) => ({ ...comment, renderedBody })),
              Effect.mapError(
                () =>
                  new ApiError({
                    kind: 'schema',
                    status: HTTP_BAD_GATEWAY,
                    message: 'The comment Markdown could not be rendered.',
                  }),
              ),
            ),
          ),
          { concurrency: CONCURRENCY },
        ),
        links,
        attachments,
        ...metadata,
        members: members.map((member) => ({
          id: member.id,
          name: member.name,
          email: member.email,
        })),
        // oxlint-disable-next-line unicorn/no-null -- The Issue detail hydration payload includes parent for parentless issues.
        parent: parent ? { ...parent, workspaceSlug } : null,
        children: children.items,
        currentUserId: scope.user.id,
        reviewTargetsFocused: url.searchParams.get('tab') === 'review-targets',
      },
    }
  })
}
export const renderIssue = function renderIssue(
  scope: RequestScope,
  url: URL,
  params: IssueRouteParams = {},
): Effect.Effect<ReactElement, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    const data = yield* loadIssue(scope, url, params)
    return (
      <IssueDetailPage
        scope={data?.scope ?? scope}
        workspaceSlug={data?.workspaceSlug ?? ''}
        // oxlint-disable-next-line unicorn/no-null -- The client page receives an explicit null initialData when the loader has no page.
        initialData={data?.initialData ?? null}
      />
    )
  })
}
export const loadMyIssues = function loadMyIssues(
  scope: RequestScope,
  url: URL,
): Effect.Effect<MyIssuesInitialData, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    const memberships = scope.workspaces
    const pages = yield* Effect.forEach(
      memberships,
      (workspace) =>
        allPages(scope, workspace.id, new URLSearchParams(issueListQuery(url, { assignee: 'me', limit: '100' }))).pipe(
          Effect.map((page) => ({ workspace, page })),
        ),
      { concurrency: CONCURRENCY },
    )
    const issues: ScopedIssue[] = pages.flatMap(({ workspace, page }) =>
      page.items.map((issue) => withWorkspaceSlug(issue, workspace.slug)),
    )
    return { issues, memberships }
  })
}
export const renderMyIssues = function renderMyIssues(
  scope: RequestScope,
  url: URL,
): Effect.Effect<ReactElement, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    return <MyIssuesPage scope={scope} initialData={yield* loadMyIssues(scope, url)} />
  })
}
export const loadEpics = function loadEpics(
  scope: RequestScope,
  url: URL,
): Effect.Effect<EpicsLoaderData | undefined, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    const workspace = workspaceSelection(scope)
    const project = selectedProject(scope)
    if (!workspace) {
      return workspace
    }
    if (!project) {
      return project
    }
    yield* checkedPageRead(() => requireDataProject(scope, project.id, workspace.id))
    const workspaceSlug = workspace.slug
    const { statuses, taskTypes } = yield* lookups(scope, workspace.id)
    const epic = taskTypes.find((entry) => entry.key === 'epic')
    const qs = filteredIssueQuery(url, scope.projects, taskTypes, project)
    qs.set('includeRollups', '1')
    qs.set('limit', '100')
    if (epic) {
      qs.set('typeId', epic.id)
    }
    const page = epic ? yield* allPages(scope, workspace.id, qs) : ({ items: [] } as IssuePage)
    return {
      workspaceSlug,
      initialData: {
        page,
        statuses,
        taskTypes,
        project,
        projects: scope.projects.filter((entry) => entry.workspace_id === workspace.id),
        search: url.search,
      },
    }
  })
}
export const renderEpics = function renderEpics(
  scope: RequestScope,
  url: URL,
): Effect.Effect<ReactElement, ReadFailure, RequestServices> {
  return Effect.gen(function* () {
    const data = yield* loadEpics(scope, url)
    return (
      <EpicsPage
        scope={scope}
        workspaceSlug={data?.workspaceSlug ?? ''}
        // oxlint-disable-next-line unicorn/no-null -- The client page receives an explicit null initialData when no project is selected.
        initialData={data?.initialData ?? null}
      />
    )
  })
}
