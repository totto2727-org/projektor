import { Schema } from 'effect'

import {
  MAX_ISSUE_BODY_LENGTH,
  MAX_ISSUE_TITLE_LENGTH,
  MIN_ISSUE_PAGE_SIZE,
  MAX_ISSUE_LIST_PAGE_SIZE,
} from '#contracts/issue-limits.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { extendStructInOrder, structInOrder } from '#contracts/ordered-schema.ts'
import { ReviewTargetSchema } from '#contracts/review-targets.ts'

const MIN_NON_EMPTY_LENGTH = 1
const NonEmpty = Schema.String.check(Schema.isMinLength(MIN_NON_EMPTY_LENGTH))
export const SelectorFields = fieldsInOrder([
  ['workspaceSlug', Schema.optional(NonEmpty)],
  ['projectId', Schema.optional(NonEmpty)],
])
export const IssueIdentitySchema = Schema.Struct({ ...SelectorFields, issueId: NonEmpty })

const IssueBodySchema = Schema.String.check(Schema.isMaxLength(MAX_ISSUE_BODY_LENGTH))
const CreateIssueFields = fieldsInOrder([
  ['projectId', NonEmpty],
  // Preserve the existing schema output while checking the title at runtime.
  [
    'title',
    Schema.String.check(
      Schema.makeFilter((title) => /\S/u.test(title), { expected: String.raw`a string matching the RegExp \S` }),
      Schema.isMaxLength(MAX_ISSUE_TITLE_LENGTH),
    ),
  ],
  ['body', Schema.optional(IssueBodySchema)],
  ['priority', Schema.optional(Schema.Literals(['urgent', 'high', 'medium', 'low', 'none']))],
  ['statusId', Schema.optional(NonEmpty)],
  ['typeId', Schema.optional(NonEmpty)],
])
export const CreateIssueSchema = Schema.Struct({ ...SelectorFields, ...CreateIssueFields })

const IssuePageLimitSchema = Schema.Number.check(
  Schema.isBetween(
    fieldsInOrder([
      ['minimum', MIN_ISSUE_PAGE_SIZE],
      ['maximum', MAX_ISSUE_LIST_PAGE_SIZE],
    ]),
  ),
)
export const IssuePageInputSchema = extendStructInOrder(SelectorFields, [
  ['statusIds', Schema.optional(Schema.String)],
  ['priorities', Schema.optional(Schema.String)],
  ['typeId', Schema.optional(Schema.String)],
  ['parentId', Schema.optional(Schema.String)],
  ['noParent', Schema.optional(Schema.String)],
  ['excludeTypeIds', Schema.optional(Schema.String)],
  ['sprintId', Schema.optional(Schema.String)],
  ['completedAfter', Schema.optional(Schema.String)],
  ['completedBefore', Schema.optional(Schema.String)],
  ['updatedAfter', Schema.optional(Schema.String)],
  ['updatedBefore', Schema.optional(Schema.String)],
  ['cursor', Schema.optional(Schema.String)],
  ['limit', Schema.optional(IssuePageLimitSchema)],
  ['includeRollups', Schema.optional(Schema.Boolean)],
])
export const SearchResultsSchema = Schema.Array(
  structInOrder([
    ['id', Schema.String],
    ['number', Schema.Number],
    ['title', Schema.String],
    ['status', Schema.String],
    ['priority', Schema.String],
    ['project_id', Schema.optionalKey(Schema.String)],
    ['project_key', Schema.optionalKey(Schema.String)],
    ['project_name', Schema.optionalKey(Schema.String)],
    ['reviewTargets', Schema.Array(ReviewTargetSchema)],
  ]),
)
export const WikiSearchResultsSchema = Schema.Array(
  structInOrder([
    ['id', Schema.String],
    ['title', Schema.String],
    ['slug', Schema.String],
    ['project_id', Schema.optionalKey(Schema.String)],
  ]),
)
export const OkSchema = Schema.Struct({ ok: Schema.Boolean })
export const CreatedSchema = Schema.Struct({ id: Schema.String })
