import { Effect, Predicate, Schema, String } from 'effect'

import { ScopeError } from '#contracts/errors.ts'
import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { ReviewFilterSchema } from '#contracts/review-targets.ts'
import type { IssueListOptions } from '#services/issues.ts'

import type { RequestScope } from './scope.ts'

const BooleanQuery = Schema.Literals(['true', '1', 'false', '0', ''])
const NumericQuery = Schema.NumberFromString.check(Schema.isFinite())

const issueListQueryFields = {
  review: Schema.optional(ReviewFilterSchema),
  status: Schema.optional(Schema.Literals(['backlog', 'todo', 'in_progress', 'in_review', 'done', 'cancelled'])),
  priority: Schema.optional(Schema.Literals(['urgent', 'high', 'medium', 'low', 'none'])),
  category: Schema.optional(Schema.Literals(['todo', 'in_progress', 'done', 'cancelled'])),
  statusId: Schema.optional(Schema.String),
  statusIds: Schema.optional(Schema.String),
  priorities: Schema.optional(Schema.String),
  parentId: Schema.optional(Schema.String),
  typeId: Schema.optional(Schema.String),
  excludeTypeIds: Schema.optional(Schema.String),
  sprintId: Schema.optional(Schema.String),
  assignee: Schema.optional(Schema.String),
  noParent: Schema.optional(BooleanQuery),
  includeRollups: Schema.optional(BooleanQuery),
  includeBody: Schema.optional(BooleanQuery),
  needsAudit: Schema.optional(BooleanQuery),
  completedAfter: Schema.optional(NumericQuery),
  completedBefore: Schema.optional(NumericQuery),
  updatedAfter: Schema.optional(NumericQuery),
  updatedBefore: Schema.optional(NumericQuery),
  cursor: Schema.optional(
    Schema.String.check(Schema.isPattern(/^\d+(?::[A-Za-z0-9-]+)?$/u, { toJsonSchema: () => [{}, true] })),
  ),
  limit: Schema.optional(NumericQuery.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100 }))),
  cfKey: Schema.optional(Schema.String),
  cfValue: Schema.optional(Schema.String),
  cfOp: Schema.optional(Schema.Literals(['eq', 'gt', 'gte', 'lt', 'lte'])),
}

const IssueListQuerySchema = Schema.fromURLSearchParams(
  Schema.Struct(issueListQueryFields).check(
    Schema.makeFilter(
      (query) =>
        (Predicate.isNullish(query.completedAfter) ||
          Predicate.isNullish(query.completedBefore) ||
          query.completedAfter <= query.completedBefore) &&
        (Predicate.isNullish(query.updatedAfter) ||
          Predicate.isNullish(query.updatedBefore) ||
          query.updatedAfter <= query.updatedBefore),
    ),
  ),
)
const decodeIssueListQuery = Schema.decodeEffect(IssueListQuerySchema)
export const decodeOptionalReviewFilter = Schema.decodeEffect(Schema.optional(ReviewFilterSchema))

type DecodedListOptions = Pick<typeof IssueListQuerySchema.Type, 'cfKey' | 'cfOp' | 'cfValue'> & {
  options: IssueListOptions
}

const DEFAULT_LIST_LIMIT = 30

const optionalBoolean = function optionalBoolean(value: string | undefined): boolean | undefined {
  return Predicate.isNullish(value) ? undefined : value === '1' || value === 'true'
}

export const decodeListOptions = function decodeListOptions(
  params: URLSearchParams,
  scope: RequestScope,
): Effect.Effect<DecodedListOptions, ScopeError> {
  return decodeIssueListQuery(params).pipe(
    Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Invalid issue filters or cursor.')),
    Effect.map(
      ({ cursor, noParent, includeRollups, includeBody, needsAudit, assignee, cfKey, cfValue, cfOp, ...fields }) => {
        const [createdAt, id] = cursor?.split(':') ?? []
        return {
          options: {
            ...fields,
            limit: fields.limit ?? DEFAULT_LIST_LIMIT,
            cursor:
              Predicate.isNotNullish(cursor) && String.isNonEmpty(cursor)
                ? { createdAt: Number(createdAt), id }
                : undefined,
            noParent: optionalBoolean(noParent),
            includeRollups: optionalBoolean(includeRollups),
            includeBody: optionalBoolean(includeBody),
            needsAudit: optionalBoolean(needsAudit),
            assignee: assignee === 'me' ? scope.user.id : assignee,
          },
          cfKey,
          cfValue,
          cfOp,
        }
      },
    ),
  )
}
