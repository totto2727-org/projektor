/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Array, Effect, Layer, Predicate } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes the native document renderer in its HTML entry point.
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { isInteractiveBrowserSession } from '#contracts/api-auth.ts'
import { deploymentBrand } from '#contracts/deployment-brand.ts'
import {
  HTTP_BAD_GATEWAY,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_NOT_FOUND,
  HTTP_OK,
  HTTP_UNAUTHORIZED,
} from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { matchesProject, queryHint, readProjectHint } from '#core/web/scope.ts'
import type { RequestScope, WorkspaceMembership } from '#core/web/scope.ts'
import { renderMarkdownEffect } from '@/components/markdown/effect.ts'
import type { RenderedMarkdown } from '@/components/markdown/render.ts'
import { browserRequest } from '@/core.ts'
import { readReviewQueueQuery, readReviewQueueSearch } from '@/effect-ui/reviews/queue.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { checkedPageRead, requireAuthenticatedDataSession, requireDataProject } from '@/server/data-context.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'

import { issueCommandRoutes, issueHeaders } from './commands.ts'
import type { IssueEditDraft } from './commands.ts'
import { commentCommandRoutes } from './comments-commands.ts'
import type { ReportCommentFailure } from './comments-commands.ts'
import { commentBodySlot, IssueCommentFailurePage } from './comments-page.ts'
import { ISSUE_BY_ID_PATH, ISSUE_DETAIL_PATH, ISSUES_PATH, MY_ISSUES_PATH } from './contract.ts'
import type { IssueView } from './contract.ts'
import {
  issueIdentifier,
  listFilters,
  readIssue,
  readIssueAggregate,
  readIssueConversation,
  readIssueLookups,
  readIssuePage,
  readMyIssues,
  workspaceSelection,
} from './data.ts'
import type { IssueInput, IssuePage } from './data.ts'
import { ISSUE_BODY_SLOT, IssueDetailPage, IssueProblemPage } from './detail-page.ts'
import type { IssueDetailProps } from './detail-page.ts'
import { IssueEditFailurePage } from './edit-page.ts'
import { IssueListPage } from './list-page.ts'
import type { IssueListProps } from './list-page.ts'
import { relationCommandRoutes } from './relations-commands.ts'
import type { ReportRelationFailure } from './relations-commands.ts'
import { IssueRelationFailurePage } from './relations-page.ts'
import { REVIEW_FOCUS } from './review-contract.ts'
import { reviewRoutes } from './review-routes.ts'
import { defaultSort, orderedWorkflow, parseWorkflowSort, readIssueView, viewLinks } from './workflow.ts'

const staticSsr = { includeProps: false }
type Document = typeof viteDocument
type IssueRead<A> = Effect.Effect<A, PageFailure, RequestServices>

const renderPage = (
  document: Document,
  rendered: HtmlServer.Rendered<unknown>,
  status = HTTP_OK,
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
    return Effect.logError('Projektor issue page failed to render.', rendered.failures).pipe(
      Effect.as(
        HttpServerResponse.text('Unable to render the issue page.', {
          status: HTTP_INTERNAL_SERVER_ERROR,
          headers: issueHeaders,
        }),
      ),
    )
  }
  return Effect.succeed(
    HttpServerResponse.text(document(rendered), { status, contentType: 'text/html', headers: issueHeaders }),
  )
}

const problemText = (failure: PageFailure): string => {
  switch (failure.status) {
    case HTTP_UNAUTHORIZED: {
      return 'Log in to view or change issues.'
    }
    case HTTP_FORBIDDEN: {
      return 'This issue request is not permitted.'
    }
    default: {
      return failure.status >= HTTP_INTERNAL_SERVER_ERROR ? 'Issue data is temporarily unavailable.' : failure.message
    }
  }
}

const report =
  (document: Document) =>
  (failure: PageFailure): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
    const message = problemText(failure)
    const page = HtmlServer.renderToHtml(IssueProblemPage, { message, back: ISSUES_PATH }, staticSsr)
    return Effect.flatMap(page, (value) => renderPage(document, value, failure.status))
  }

const retainDraft =
  (document: Document) =>
  (failure: PageFailure, draft: IssueEditDraft, back: string): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
    const page = HtmlServer.renderToHtml(IssueEditFailurePage, { error: problemText(failure), draft, back }, staticSsr)
    return Effect.flatMap(page, (value) => renderPage(document, value, failure.status))
  }

const reportRelationFailure =
  (document: Document): ReportRelationFailure =>
  (failure, recovery) => {
    if (!recovery) {
      return report(document)(failure)
    }
    const draft = failure.status === HTTP_UNAUTHORIZED || failure.status === HTTP_FORBIDDEN ? undefined : recovery.draft
    const page = HtmlServer.renderToHtml(
      IssueRelationFailurePage,
      { message: problemText(failure), back: recovery.back, draft },
      staticSsr,
    )
    return Effect.flatMap(page, (value) => renderPage(document, value, failure.status))
  }

const reportCommentFailure =
  (document: Document): ReportCommentFailure =>
  (failure, recovery) => {
    if (!recovery) {
      return report(document)(failure)
    }
    const draft = failure.status === HTTP_UNAUTHORIZED || failure.status === HTTP_FORBIDDEN ? undefined : recovery.draft
    const page = HtmlServer.renderToHtml(
      IssueCommentFailurePage,
      { message: problemText(failure), back: recovery.back, draft },
      staticSsr,
    )
    return Effect.flatMap(page, (value) => renderPage(document, value, failure.status))
  }

const issueViewResults = (
  input: IssueInput,
  data: { workspace: WorkspaceMembership; query: URLSearchParams; view: IssueView },
): Effect.Effect<IssuePage, PageFailure> =>
  data.view === 'list'
    ? readIssuePage(input, data.workspace, data.query)
    : Effect.map(readIssueAggregate(input, data.workspace, data.query), (items) => ({ items }))

const nextIssuePageHref = (url: URL, workspaceSlug: string, cursor: IssuePage['nextCursor']): string | undefined => {
  if (Predicate.isNullish(cursor)) {
    return undefined
  }
  const query = new URLSearchParams(url.searchParams)
  query.set('cursor', `${cursor}`)
  query.set('workspace', workspaceSlug)
  return `${ISSUES_PATH}?${query}`
}

const projectWorkflowRows = (
  page: IssuePage,
  view: Pick<IssueListProps, 'view' | 'sort'>,
  access: { interactive: boolean; activeProjects: ReadonlySet<string> },
): IssueListProps['workflowRows'] =>
  view.view === 'list'
    ? []
    : orderedWorkflow(page.items, view.sort).map((issue) => ({
        id: issue.id,
        project_id: issue.project_id,
        project_key: issue.project_key,
        number: issue.number,
        title: issue.title,
        priority: issue.priority,
        status_id: issue.status_id,
        status_key: issue.status_key,
        status_name: issue.status_name,
        status_category: issue.status_category,
        assignee_name: issue.assignee_name,
        reviewTargets: issue.reviewTargets,
        canEdit: access.interactive && isNonEmptyText(issue.project_id) && access.activeProjects.has(issue.project_id),
      }))

const ambiguousProjects = (scope: RequestScope, url: URL): IssueListProps['projectChoices'] => {
  if (scope.selection.kind !== 'selection-required' || scope.selection.target !== 'project') {
    return undefined
  }
  const projectHint = readProjectHint(url)
  const workspace = queryHint(url, 'workspace')
  return isNonEmptyText(projectHint)
    ? scope.projects.filter(
        (project) =>
          matchesProject(project, projectHint) && (!isNonEmptyText(workspace) || project.workspace_slug === workspace),
      )
    : undefined
}

const workspaceList = Effect.gen(function* () {
  const services = yield* RequestServices
  const scope = yield* services.scope({ requireWorkspace: true })
  yield* checkedPageRead(() => {
    requireAuthenticatedDataSession(scope)
  })
  const selection = workspaceSelection(scope)
  const queueQuery = yield* readReviewQueueQuery(services.url.searchParams)
  const view = isNonEmptyText(queueQuery.q?.trim()) ? 'list' : readIssueView(services.url.searchParams)
  const sort = parseWorkflowSort(services.url.searchParams.get('sort'))
  const props: IssueListProps = {
    brandName: deploymentBrand(services.env).name,
    title: { list: 'Issues', board: 'Issue Board', backlog: 'Backlog' }[view],
    current: 'workspace',
    view,
    views: viewLinks(services.url.searchParams),
    sort,
    workflowRows: [],
    workspaces: scope.workspaces,
    issues: [],
    projects: [],
    statuses: [],
    canCreate: false,
  }
  if (!selection) {
    const projectChoices = ambiguousProjects(scope, services.url)
    return projectChoices ? { ...props, projectChoices } : props
  }
  const { workspace } = selection
  const project = selection.kind === 'project' ? selection.project : undefined
  const input = { core: services.core, request: browserRequest(services.request) }
  const query = listFilters(services.url, project)
  const { page, search, lookups } = yield* Effect.all(
    {
      page: isNonEmptyText(queueQuery.q?.trim())
        ? Effect.succeed<IssuePage>({ items: [] })
        : issueViewResults(input, { workspace, query, view }),
      search: readReviewQueueSearch(input, { workspace, project, query: queueQuery }),
      lookups: readIssueLookups(input, workspace),
    },
    { concurrency: 'unbounded' },
  )
  const projects = scope.projects.filter((entry) => entry.workspace_id === workspace.id)
  const activeProjects = new Set(
    projects.filter((entry) => Predicate.isNullish(entry.archived_at)).map((entry) => entry.id),
  )
  const interactive = isInteractiveBrowserSession(scope.auth)
  return {
    ...props,
    projects,
    workspaceSlug: workspace.slug,
    projectId: project?.id,
    statuses: lookups.statuses,
    status: services.url.searchParams.get('status') ?? undefined,
    priority: services.url.searchParams.get('priority') ?? undefined,
    reviewQueue: {
      workspaceSlug: workspace.slug,
      project: project ? { key: project.key, name: project.name } : undefined,
      params: services.url.searchParams.toString(),
      review: queueQuery.review,
      nextCursor: page.nextCursor ?? undefined,
    },
    issues: view === 'list' ? (search ?? page.items.map((issue) => ({ ...issue, workspaceSlug: workspace.slug }))) : [],
    workflowRows: projectWorkflowRows(page, props, { interactive, activeProjects }),
    canCreate: interactive && Predicate.isTruthy(activeProjects.size),
    next: nextIssuePageHref(services.url, workspace.slug, page.nextCursor),
  }
})

const assignedList = Effect.gen(function* () {
  const services = yield* RequestServices
  const scope = yield* services.scope({ workspaceHint: '', projectHint: '' })
  yield* checkedPageRead(() => {
    requireAuthenticatedDataSession(scope)
  })
  const issues = yield* readMyIssues({ core: services.core, request: browserRequest(services.request) }, scope)
  return {
    brandName: deploymentBrand(services.env).name,
    title: 'My Issues',
    current: 'assigned',
    view: 'list',
    views: [],
    sort: defaultSort,
    workflowRows: [],
    workspaces: scope.workspaces,
    issues,
    projects: [],
    statuses: [],
    canCreate: false,
  } satisfies IssueListProps
})

const readDetail: Effect.Effect<IssueDetailProps, PageFailure, RequestServices | HttpRouter.RouteContext> = Effect.gen(
  function* () {
    const services = yield* RequestServices
    const params = yield* HttpRouter.params
    const scope = yield* services.scope({ requireWorkspace: true, projectHint: params.projectSlug })
    yield* checkedPageRead(() => {
      requireAuthenticatedDataSession(scope)
    })
    const selection = workspaceSelection(scope)
    if (!selection) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Select a workspace to view this issue.')
    }
    const { workspace } = selection
    const projectId = selection.kind === 'project' ? selection.project.id : undefined
    const identifier =
      isNonEmptyText(params.issueNumber) && selection.kind === 'project'
        ? yield* issueIdentifier(selection.project, params.issueNumber)
        : services.url.searchParams.get('id')
    if (!isNonEmptyText(identifier)) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Issue not found.')
    }
    const input = { core: services.core, request: browserRequest(services.request) }
    const issue = yield* readIssue(input, { workspace, identifier, projectId })
    const project = yield* checkedPageRead(() => requireDataProject(scope, issue.project_id ?? '', workspace.id))
    const { attachments, comments, links, lookups, members } = yield* readIssueConversation(input, {
      workspace,
      issue,
      project,
    })
    const canEdit = isInteractiveBrowserSession(scope.auth) && Predicate.isNullish(project.archived_at)
    return {
      brandName: deploymentBrand(services.env).name,
      workspaceSlug: workspace.slug,
      projectId: project.id,
      projectName: project.name,
      issue,
      attachments,
      comments,
      commentAccess: {
        ownIds:
          canEdit && workspace.role !== 'viewer'
            ? comments.filter((entry) => entry.author_id === scope.user.id).map((entry) => entry.id)
            : [],
        mayModerate: canEdit && (workspace.role === 'admin' || workspace.role === 'owner'),
      },
      links,
      members,
      statuses: lookups.statuses,
      reviewFocused: services.url.searchParams.get('tab') === REVIEW_FOCUS,
      canEdit,
    }
  },
)

const insertMarkdown = (html: string, slots: ReadonlyMap<string, RenderedMarkdown>): string =>
  html.replaceAll(/<div id="(?<id>projektor-markdown-(?:issue|comment-\d+))"><\/div>/gu, (slot, id: string) => {
    const markdown = slots.get(id)
    return markdown ? `<div id="${id}" class="rendered-markdown">${markdown.html}</div>` : slot
  })

const composeDetail = (props: IssueDetailProps): Effect.Effect<HtmlServer.Rendered<unknown>, ApiError> =>
  Effect.gen(function* () {
    const rendered = yield* HtmlServer.renderToHtml(IssueDetailPage, props, staticSsr)
    const sources = props.comments.map((comment, index) => [commentBodySlot(index), comment.body] as const)
    if (isNonEmptyText(props.issue.body)) {
      sources.push([ISSUE_BODY_SLOT, props.issue.body])
    }
    const markdowns = yield* Effect.forEach(
      sources,
      ([id, source]) => Effect.map(renderMarkdownEffect(source), (markdown) => [id, markdown] as const),
      { concurrency: 4 },
    )
    const slots = new Map(markdowns)
    return { ...rendered, html: insertMarkdown(rendered.html, slots) }
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ApiError({
          kind: 'schema',
          status: HTTP_BAD_GATEWAY,
          message: 'Issue Markdown could not be rendered.',
          cause,
        }),
    ),
  )

/**
 * Register authenticated issue reads and writes using the Web host's request services.
 * @param {Document} document The native Vite HTML document renderer.
 * @returns {Layer.Layer} Native HTTP routes consuming request-local Web services.
 */
export const issueRoutes = (
  document: Document,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> => {
  const onFailure = report(document)
  const respond = (page: HtmlServer.Rendered<unknown>): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
    renderPage(document, page)
  const list = (
    props: IssueRead<IssueListProps>,
  ): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> => {
    const page = Effect.flatMap(props, (value) => HtmlServer.renderToHtml(IssueListPage, value, staticSsr))
    const response = Effect.flatMap(page, respond)
    return Effect.matchEffect(response, { onFailure, onSuccess: Effect.succeed })
  }
  const renderedDetail = Effect.flatMap(readDetail, composeDetail)
  const detailResponse = Effect.flatMap(renderedDetail, respond)
  const detailPage = Effect.matchEffect(detailResponse, { onFailure, onSuccess: Effect.succeed })
  return Layer.mergeAll(
    HttpRouter.add('GET', ISSUES_PATH, list(workspaceList)),
    HttpRouter.add('GET', MY_ISSUES_PATH, list(assignedList)),
    HttpRouter.add('GET', ISSUE_BY_ID_PATH, detailPage),
    HttpRouter.add('GET', ISSUE_DETAIL_PATH, detailPage),
    issueCommandRoutes(onFailure, retainDraft(document)),
    reviewRoutes(onFailure),
    relationCommandRoutes(reportRelationFailure(document)),
    commentCommandRoutes(reportCommentFailure(document)),
  )
}
