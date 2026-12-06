import { Array, Effect, Option, Predicate, Schema } from 'effect'

import { ApiError, ScopeError } from '#contracts/errors.ts'
import { HTTP_BAD_GATEWAY, HTTP_BAD_REQUEST, HTTP_UNPROCESSABLE_CONTENT } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { AGGREGATE_PAGE_SIZE, MAX_AGGREGATE_ISSUES } from '#contracts/web-limits.ts'
import {
  AttachmentsSchema,
  CommentsSchema,
  IssuePageSchema,
  IssueSchema,
  LinksSchema,
  MemberSchema,
  StatusesSchema,
  TaskTypesSchema,
} from '#contracts/web-schemas/issues.ts'
import type { CoreRpcShape } from '#core/contract.ts'
import type { ProjectSummary, RequestScope, WebRequest, WorkspaceMembership } from '#core/web/scope.ts'
import { coreResult } from '@/core.ts'
import { slugify } from '@/features/issues/lib/slugify.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'
import type { PageFailure } from '@/request.ts'

import { ISSUES_PATH } from './contract.ts'

export type IssueInput = Readonly<{ core: CoreRpcShape; request: WebRequest }>
export type Issue = typeof IssueSchema.Type
export type IssuePage = typeof IssuePageSchema.Type
export type IssueLinkIdentity = Pick<Issue, 'id' | 'number' | 'project_key' | 'title'> & {
  workspaceSlug: string
}
export type IssueRow = IssueLinkIdentity & Pick<Issue, 'priority' | 'status_name'>
export type IssueSelection = Extract<RequestScope['selection'], { kind: 'workspace' | 'project' }>

export const IssueLookupsSchema = Schema.Struct({ statuses: StatusesSchema, taskTypes: TaskTypesSchema })
const IssueMembersSchema = Schema.Array(MemberSchema)
const CONCURRENT_WORKSPACES = 4
const POSITIVE_ISSUE_NUMBER = /^[1-9]\d*$/u
const openStatuses = new Set(['todo', 'in_progress', 'in_review'])
const statusOrder = ['in_review', 'in_progress', 'todo', 'backlog']
const priorityOrder = ['urgent', 'high', 'medium', 'low', 'none']

export const issueHref = (issue: IssueLinkIdentity): string =>
  issueUrl({ ...issue, title: slugify(issue.title) || 'issue' }, issue.workspaceSlug)

export const issuesHref = (workspaceSlug: string, projectId?: string): string => {
  const query = new URLSearchParams({ workspace: workspaceSlug })
  if (isNonEmptyText(projectId)) {
    query.set('project', projectId)
  }
  return `${ISSUES_PATH}?${query}`
}

export const workspaceSelection = (scope: RequestScope): IssueSelection | undefined =>
  scope.selection.kind === 'workspace' || scope.selection.kind === 'project' ? scope.selection : undefined

export const issueIdentifier = (project: ProjectSummary, number: string): Effect.Effect<string, PageFailure> =>
  POSITIVE_ISSUE_NUMBER.test(number) && Number.isSafeInteger(Number(number))
    ? Effect.succeed(`${project.key}-${number}`)
    : Effect.fail(new ScopeError(HTTP_BAD_REQUEST, 'The issue reference is not valid.'))

export const readIssue = (
  input: IssueInput,
  target: {
    workspace: WorkspaceMembership
    identifier: string
    projectId?: string
  },
): Effect.Effect<Issue, PageFailure> =>
  coreResult(
    IssueSchema,
    input.core.webIssue(input.request, {
      workspaceId: target.workspace.id,
      identifier: target.identifier,
      projectId: target.projectId,
    }),
  )

export const readIssuePage = (
  input: IssueInput,
  workspace: WorkspaceMembership,
  query: URLSearchParams,
): Effect.Effect<IssuePage, PageFailure> =>
  coreResult(IssuePageSchema, input.core.webIssuePage(input.request, workspace.id, query.toString()))

export const readIssueLookups = (
  input: IssueInput,
  workspace: WorkspaceMembership,
): Effect.Effect<typeof IssueLookupsSchema.Type, PageFailure> =>
  coreResult(IssueLookupsSchema, input.core.webIssueLookups(input.request, workspace.id))

export const readIssueConversation = (
  input: IssueInput,
  target: {
    workspace: WorkspaceMembership
    issue: Issue
    project: ProjectSummary
  },
): Effect.Effect<
  {
    attachments: typeof AttachmentsSchema.Type
    comments: typeof CommentsSchema.Type
    links: typeof LinksSchema.Type
    lookups: typeof IssueLookupsSchema.Type
    members: typeof IssueMembersSchema.Type
  },
  PageFailure
> => {
  const { workspace, project, issue } = target
  const locator = { workspaceId: workspace.id, identifier: issue.id, projectId: project.id }
  return Effect.all(
    {
      attachments: coreResult(AttachmentsSchema, input.core.webIssueAttachments(input.request, locator)),
      comments: coreResult(CommentsSchema, input.core.webIssueComments(input.request, locator)),
      links: coreResult(LinksSchema, input.core.webIssueLinks(input.request, locator)),
      lookups: readIssueLookups(input, workspace),
      members: coreResult(IssueMembersSchema, input.core.webIssueMembers(input.request, workspace.id)),
    },
    { concurrency: 'unbounded' },
  )
}

const allowedFilters = new Set([
  'review',
  'statusId',
  'statusIds',
  'priorities',
  'category',
  'parentId',
  'typeId',
  'excludeTypeIds',
  'sprintId',
  'assignee',
  'noParent',
  'includeRollups',
  'needsAudit',
  'completedAfter',
  'completedBefore',
  'updatedAfter',
  'updatedBefore',
  'cursor',
  'limit',
  'cfKey',
  'cfValue',
  'cfOp',
])

export const listFilters = (url: URL, project?: ProjectSummary): URLSearchParams => {
  const query = new URLSearchParams([...url.searchParams].filter(([key]) => allowedFilters.has(key)))
  const status = url.searchParams.get('status')
  if (isNonEmptyText(status)) {
    query.set('statusIds', status)
  }
  const priority = url.searchParams.get('priority')
  if (isNonEmptyText(priority)) {
    query.set('priorities', priority)
  }
  if (project) {
    query.set('project', project.id)
  }
  return query
}

export const readIssueAggregate = (
  input: IssueInput,
  workspace: WorkspaceMembership,
  filters: URLSearchParams,
): Effect.Effect<Issue[], PageFailure> =>
  Effect.gen(function* () {
    const query = new URLSearchParams(filters)
    query.delete('cursor')
    query.set('limit', `${AGGREGATE_PAGE_SIZE}`)
    const items: Issue[] = []
    const cursors = new Set<string>()
    const fetchPage = Effect.gen(function* () {
      const page = yield* readIssuePage(input, workspace, query)
      items.push(...page.items)
      if (Predicate.isNullish(page.nextCursor)) {
        return true
      }
      if (items.length >= MAX_AGGREGATE_ISSUES || cursors.size * AGGREGATE_PAGE_SIZE >= MAX_AGGREGATE_ISSUES) {
        return yield* new ApiError({
          kind: 'request',
          status: HTTP_UNPROCESSABLE_CONTENT,
          message: `This view supports at most ${MAX_AGGREGATE_ISSUES} issues. Narrow the filters or use the paginated list.`,
        })
      }
      const cursor = page.nextCursor
      if (cursors.has(cursor)) {
        return yield* new ApiError({
          kind: 'schema',
          status: HTTP_BAD_GATEWAY,
          message: 'The data query returned a repeated issue cursor.',
        })
      }
      cursors.add(cursor)
      query.set('cursor', cursor)
      return false
    })
    yield* Effect.repeat(fetchPage, { until: (complete) => complete })
    return items
  })

const rank = (order: string[], value: string | undefined): number =>
  Option.getOrElse(
    Array.findFirstIndex(order, (entry) => entry === value),
    () => order.length,
  )
const issueStatusRank = (issue: Issue): number =>
  rank(
    statusOrder,
    issue.status_key === 'backlog' || issue.status_key === 'in_review' ? issue.status_key : issue.status_category,
  )

export const readMyIssues = (input: IssueInput, scope: RequestScope): Effect.Effect<IssueRow[], PageFailure> =>
  Effect.forEach(
    scope.workspaces,
    (workspace) =>
      readIssueAggregate(input, workspace, new URLSearchParams({ assignee: 'me' })).pipe(
        Effect.map((issues) => issues.map((issue) => ({ ...issue, workspaceSlug: workspace.slug }))),
      ),
    { concurrency: CONCURRENT_WORKSPACES },
  ).pipe(
    Effect.map((batches) =>
      Array.flatten(batches)
        .filter((issue) => openStatuses.has(issue.status_category ?? ''))
        .toSorted(
          (left, right) =>
            issueStatusRank(left) - issueStatusRank(right) ||
            rank(priorityOrder, left.priority) - rank(priorityOrder, right.priority) ||
            right.updated_at - left.updated_at,
        ),
    ),
  )
