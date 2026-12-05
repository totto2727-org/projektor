import { Effect, Predicate, Schema } from 'effect'

import { ScopeError } from '#contracts/errors.ts'
import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { trimNonEmptyText } from '#contracts/non-empty-text.ts'
import { ReviewFilterSchema } from '#contracts/review-targets.ts'
import { SearchResultsSchema } from '#contracts/web-schemas/issue-actions.ts'
import type { ProjectSummary, WorkspaceMembership } from '#core/web/scope.ts'
import { coreResult } from '@/core.ts'
import type { IssueInput } from '@/effect-ui/issues/data.ts'
import type { PageFailure } from '@/request.ts'

const QueueQuery = Schema.fromURLSearchParams(
  Schema.Struct({ review: Schema.optional(ReviewFilterSchema), q: Schema.optional(Schema.String) }),
)
const decodeQueueQuery = Schema.decodeEffect(QueueQuery)
type SearchRow = (typeof SearchResultsSchema.Type)[number] & { workspaceSlug: string; status_name: string }

export const readReviewQueueQuery = (params: URLSearchParams): Effect.Effect<typeof QueueQuery.Type, PageFailure> =>
  decodeQueueQuery(params).pipe(
    Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Invalid issue search or review filter.')),
  )

export const readReviewQueueSearch = (
  { core, request }: IssueInput,
  {
    workspace,
    project,
    query,
  }: {
    workspace: WorkspaceMembership
    project?: ProjectSummary
    query: typeof QueueQuery.Type
  },
): Effect.Effect<SearchRow[] | undefined, PageFailure> => {
  const term = trimNonEmptyText(query.q)
  return Predicate.isNotNullish(term)
    ? coreResult(
        SearchResultsSchema,
        core.webIssueSearch(request, {
          workspaceId: workspace.id,
          query: term,
          projectId: project?.id,
          review: query.review,
        }),
      ).pipe(
        Effect.map((rows) => rows.map((row) => ({ ...row, workspaceSlug: workspace.slug, status_name: row.status }))),
      )
    : Effect.succeed(undefined)
}
