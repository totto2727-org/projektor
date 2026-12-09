import { Effect, Predicate, Schema, SchemaTransformation } from 'effect'

import { IssueBodyText, IssueTitleText } from '#contracts/free-text.ts'
import { MAX_ISSUE_LIST_PAGE_SIZE, MIN_ISSUE_PAGE_SIZE } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import {
  BooleanQuerySchema,
  NonNegativeInt,
  NumberQuerySchema,
  PrioritySchema,
  StatusSchema,
  TaxonomyIdEffectSchema,
  UuidSchema,
  fieldIssue,
  structInOrder,
} from './common.ts'
import { CustomFieldFilterSchema } from './custom-fields.ts'

const MAX_LABEL_LENGTH = 50
const MAX_LABEL_COUNT = 20
const DEFAULT_LIST_PAGE_SIZE = 30
const DEFAULT_SEARCH_PAGE_SIZE = 20
const MAX_SEARCH_PAGE_SIZE = 50
const MAX_BATCH_SIZE = 50
const EMPTY_BATCH_SIZE = 0

export const ISSUE_CLEAR_FIELDS = ['assigneeId', 'parentId', 'typeId', 'statusId'] as const

const IssueLabel = Schema.String.check(Schema.isMaxLength(MAX_LABEL_LENGTH))
const IssueLabels = Schema.Array(IssueLabel).check(Schema.isMaxLength(MAX_LABEL_COUNT))
const CustomFieldsRecord = Schema.Record(Schema.String, Schema.Unknown)
const IssueClearFields = Schema.NonEmptyArray(Schema.Literals(ISSUE_CLEAR_FIELDS)).check(
  Schema.isMaxLength(ISSUE_CLEAR_FIELDS.length),
)
const OptionalPrLink = Schema.String.pipe(
  Schema.decodeTo(
    Schema.UndefinedOr(Schema.String),
    SchemaTransformation.transform({
      decode: (value) => (URL.canParse(value) ? value : undefined),
      encode: (value) => value ?? '',
    }),
  ),
)

export const CreateIssueSchema = structInOrder([
  ['projectId', Schema.String.annotate({ description: 'UUID of the project, or a project key like PROJ' })],
  ['title', IssueTitleText],
  ['body', Schema.optionalKey(IssueBodyText)],
  ['status', Schema.optionalKey(StatusSchema)],
  [
    'statusId',
    Schema.optionalKey(TaxonomyIdEffectSchema.annotate({ description: 'UUID of the task status to assign' })),
  ],
  ['priority', Schema.optionalKey(PrioritySchema)],
  ['assigneeId', Schema.optionalKey(UuidSchema.annotate({ description: 'UUID of the user to assign' }))],
  ['labels', Schema.optionalKey(IssueLabels)],
  [
    'parentId',
    Schema.optionalKey(
      Schema.NonEmptyString.annotate({ description: 'UUID of the parent issue, or a ref like PROJ-42 (max depth 5)' }),
    ),
  ],
  ['typeId', Schema.optionalKey(TaxonomyIdEffectSchema.annotate({ description: 'UUID of the task type to assign' }))],
  ['customFields', Schema.optionalKey(CustomFieldsRecord)],
])

/*
 * PROJ-254: completion report an agent (or human) submits when entering review /
 * before an issue can be marked done. Exported (PROJ-929) so finish_work's schema can
 * reuse it rather than duplicating the shape.
 */
export const CompletionReportSchema = structInOrder([
  ['summary', Schema.NonEmptyString],
  ['verification', Schema.NonEmptyString],
  ['prLink', Schema.optionalKey(OptionalPrLink)],
])

export const UpdateIssueFields = structInOrder([
  ['title', Schema.optionalKey(IssueTitleText)],
  ['body', Schema.optionalKey(IssueBodyText)],
  ['status', Schema.optionalKey(StatusSchema)],
  ['statusId', Schema.optionalKey(TaxonomyIdEffectSchema.annotate({ description: 'UUID of the task status' }))],
  ['priority', Schema.optionalKey(PrioritySchema)],
  ['assigneeId', Schema.optionalKey(UuidSchema)],
  ['labels', Schema.optionalKey(IssueLabels)],
  [
    'parentId',
    Schema.optionalKey(
      Schema.NonEmptyString.annotate({ description: 'UUID of the parent issue, or a ref like PROJ-42' }),
    ),
  ],
  ['typeId', Schema.optionalKey(TaxonomyIdEffectSchema)],
  [
    'clear',
    Schema.optionalKey(
      IssueClearFields.annotate({
        description:
          'Remove these references. Clearing statusId uses the built-in status key from status (default: backlog).',
      }),
    ),
  ],
  ['customFields', Schema.optionalKey(CustomFieldsRecord)],
  [
    'agentSessionId',
    Schema.optionalKey(
      UuidSchema.annotate({
        description: 'Your agent session id (from register_agent) — identifies this update as agent-initiated',
      }),
    ),
  ],
  [
    'completionReport',
    Schema.optionalKey(
      CompletionReportSchema.annotate({
        description: 'Required when an agent moves an issue into in_review; also gates the done transition',
      }),
    ),
  ],
])

export const UpdateIssueSchema = UpdateIssueFields.check(
  Schema.makeFilter((obj) =>
    Object.values(obj).some((value) => Predicate.isNotNullish(value)) ? undefined : 'Nothing to update',
  ),
  Schema.makeFilter((obj) =>
    obj.clear?.some((key) => Predicate.isNotNullish(obj[key])) === true
      ? fieldIssue('clear', 'A field cannot be set and cleared in the same issue update')
      : undefined,
  ),
)

const CursorString = Schema.String.check(
  Schema.isPattern(/^\d+(?::[A-Za-z0-9-]+)?$/u, {
    message: String.raw`Invalid string: must match pattern /^\d+(?::[A-Za-z0-9-]+)?$/`,
  }),
)
const ParsedIssueCursor = Schema.Struct({
  createdAt: Schema.Finite,
  id: Schema.optionalKey(Schema.String),
})

export const IssueListCursorSchema = Schema.Union([NonNegativeInt, CursorString]).pipe(
  Schema.decodeTo(
    ParsedIssueCursor,
    SchemaTransformation.transform({
      decode: (cursor) => {
        if (Predicate.isNumber(cursor)) {
          return { createdAt: cursor }
        }
        const [createdAt, id] = cursor.split(':')
        return Predicate.isNotNullish(id) ? { createdAt: Number(createdAt), id } : { createdAt: Number(createdAt) }
      },
      encode: ({ createdAt, id }) => (Predicate.isNotNullish(id) ? `${createdAt}:${id}` : createdAt),
    }),
  ),
)

const IssueCategoryFilter = Schema.Literals(['todo', 'in_progress', 'done', 'cancelled']).annotate({
  description: 'Filter by status category',
})
const IssueListLimit = NumberQuerySchema.check(
  Schema.isGreaterThanOrEqualTo(MIN_ISSUE_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_ISSUE_LIST_PAGE_SIZE),
)
  .annotate({ description: 'Max 100' })
  .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_LIST_PAGE_SIZE)))

const AssigneeFilter = Schema.Union([Schema.Literal('me'), Schema.String]).annotate({
  description: 'Filter by assignee user ID, or "me" for the calling user',
})

const IssueSelectionFields = fieldsInOrder([
  ['status', Schema.optionalKey(StatusSchema)],
  ['statusId', Schema.optionalKey(TaxonomyIdEffectSchema.annotate({ description: 'Filter by task status ID' }))],
  [
    'statusIds',
    Schema.optionalKey(Schema.String.annotate({ description: 'Comma-separated task status IDs (OR-matched)' })),
  ],
  ['category', Schema.optionalKey(IssueCategoryFilter)],
  ['priority', Schema.optionalKey(PrioritySchema)],
  [
    'priorities',
    Schema.optionalKey(
      Schema.String.annotate({ description: 'Comma-separated priorities (OR-matched), e.g. urgent,high' }),
    ),
  ],
  [
    'projectId',
    Schema.optionalKey(Schema.String.annotate({ description: 'UUID of the project, or a project key like PROJ' })),
  ],
  /*
   * PROJ-444: "me" is a sentinel the service resolves to ctx.userId — kept visible in
   * the schema so both surfaces document it.
   */
  ['assignee', Schema.optionalKey(AssigneeFilter)],
  [
    'parentId',
    Schema.optionalKey(
      Schema.String.annotate({
        description: 'Filter by parent issue ID, or a ref like PROJ-42 (returns direct children only)',
      }),
    ),
  ],
  [
    'noParent',
    Schema.optionalKey(
      BooleanQuerySchema.annotate({ description: 'Only return issues with no parent (top-level issues)' }),
    ),
  ],
  ['typeId', Schema.optionalKey(TaxonomyIdEffectSchema.annotate({ description: 'Filter by task type ID' }))],
  [
    'excludeTypeIds',
    Schema.optionalKey(
      Schema.String.annotate({ description: 'Comma-separated task type IDs to exclude (e.g. the epic type)' }),
    ),
  ],
  ['sprintId', Schema.optionalKey(UuidSchema.annotate({ description: 'Filter by sprint ID' }))],
])

const IssueResultFields = fieldsInOrder([
  [
    'completedAfter',
    Schema.optionalKey(
      NumberQuerySchema.annotate({ description: 'Only issues marked completed at or after this epoch-seconds time' }),
    ),
  ],
  [
    'completedBefore',
    Schema.optionalKey(
      NumberQuerySchema.annotate({ description: 'Only issues marked completed at or before this epoch-seconds time' }),
    ),
  ],
  [
    'updatedAfter',
    Schema.optionalKey(
      NumberQuerySchema.annotate({ description: 'Only issues last edited at or after this epoch-seconds time' }),
    ),
  ],
  [
    'updatedBefore',
    Schema.optionalKey(
      NumberQuerySchema.annotate({ description: 'Only issues last edited at or before this epoch-seconds time' }),
    ),
  ],
  /*
   * PROJ-375: surface agent-initiated done-closures whose evidence wasn't
   * externally checkable, for periodic human audit.
   */
  [
    'needsAudit',
    Schema.optionalKey(
      BooleanQuerySchema.annotate({
        description:
          'Filter to agent-initiated done-closures flagged for human audit — true for ' +
          'unverifiable evidence, false for externally-checkable evidence',
      }),
    ),
  ],
  /*
   * PROJ-441: compute child rollups for the returned page in one grouped query
   * (see computeChildRollupsForParents in services/issues.ts) instead of the
   * frontend fanning out a getIssue call per row.
   */
  [
    'includeRollups',
    Schema.optionalKey(
      BooleanQuerySchema.annotate({
        description: 'Attach a `rollup` of child status counts (total/byStatus/done/remaining) to each returned item',
      }),
    ),
  ],
  /*
   * PROJ-442: list items omit `body` by default (it's rarely needed and can be
   * large); set this to restore it.
   */
  [
    'includeBody',
    Schema.optionalKey(
      BooleanQuerySchema.annotate({ description: 'Include the `body` field on each item (omitted by default)' }),
    ),
  ],
  /*
   * PROJ-857: `<created_at>:<id>` — created_at alone (1 s precision) skipped rows
   * created in the same second across a page boundary. A bare number (the old
   * format) is still accepted from clients holding a pre-upgrade cursor.
   */
  [
    'cursor',
    Schema.optionalKey(
      IssueListCursorSchema.annotate({
        description: "Pagination cursor: pass the previous page's `next` unchanged",
      }),
    ),
  ],
  ['limit', IssueListLimit],
])

export const ListIssuesSchema = Schema.Struct({
  ...IssueSelectionFields,
  ...CustomFieldFilterSchema.fields,
  // Date-range filters (PROJ-212), epoch seconds; inclusive bounds.
  ...IssueResultFields,
})

export const GetIssueFields = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String.annotate({ description: 'Project key and number, e.g. PROJ-42' })),
})

export const GetIssueSchema = GetIssueFields.check(
  Schema.makeFilter((obj) =>
    isNonEmptyText(obj.id) || isNonEmptyText(obj.ref) ? undefined : 'Provide either id or ref',
  ),
)

const StringArray = Schema.Array(Schema.String)
type StringList = typeof StringArray.Type

// PROJ-931: accepts either a real array (MCP JSON) or a comma-separated string
// (REST query param), same convention as the existing statusIds/excludeTypeIds filters.
const CommaOrArraySchema = Schema.Union([Schema.String, StringArray]).pipe(
  Schema.decodeTo(
    StringArray,
    SchemaTransformation.transform<StringList, string | StringList>({
      decode: (statuses) =>
        (Predicate.isString(statuses) ? statuses.split(',') : statuses).map((status) => status.trim()).filter(Boolean),
      encode: (statuses) => statuses,
    }),
  ),
)

const batchIssueCount = function batchIssueCount(input: Readonly<{ refs?: StringList; ids?: StringList }>): number {
  return (input.refs?.length ?? EMPTY_BATCH_SIZE) + (input.ids?.length ?? EMPTY_BATCH_SIZE)
}

export const GetIssuesBatchFields = structInOrder([
  [
    'refs',
    Schema.optionalKey(CommaOrArraySchema.annotate({ description: 'Refs like PROJ-42 (max 50 combined with ids)' })),
  ],
  ['ids', Schema.optionalKey(CommaOrArraySchema.annotate({ description: 'Issue UUIDs (max 50 combined with refs)' }))],
  [
    'includeBody',
    Schema.optionalKey(
      BooleanQuerySchema.annotate({ description: "Include each issue's `body` (omitted by default)" }),
    ),
  ],
])

export const GetIssuesBatchSchema = GetIssuesBatchFields.check(
  Schema.makeFilter((obj) => (batchIssueCount(obj) > EMPTY_BATCH_SIZE ? undefined : 'Provide refs or ids')),
  Schema.makeFilter((obj) =>
    batchIssueCount(obj) <= MAX_BATCH_SIZE ? undefined : 'At most 50 issues per call (refs + ids combined)',
  ),
)

const SearchIssuesLimit = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(MIN_ISSUE_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_SEARCH_PAGE_SIZE),
)
  .annotate({ description: 'Max 50' })
  .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SEARCH_PAGE_SIZE)))

export const SearchIssuesInputSchema = structInOrder([
  ['query', Schema.NonEmptyString],
  [
    'projectId',
    Schema.optionalKey(
      Schema.String.annotate({ description: 'Restrict search to a specific project — UUID or project key like PROJ' }),
    ),
  ],
  ['limit', SearchIssuesLimit],
])

export const LinkTypeInputEnum = Schema.Literals(['blocks', 'blocked_by', 'relates_to', 'duplicates'])
export const LinkTypeStoredEnum = Schema.Literals(['blocks', 'relates_to', 'duplicates'])

export const CreateIssueLinkSchema = Schema.Struct({
  sourceIssueId: Schema.String.annotate({ description: 'UUID of the source issue, or a ref like PROJ-42' }),
  targetIssueId: Schema.String.annotate({ description: 'UUID of the target issue, or a ref like PROJ-42' }),
  type: LinkTypeInputEnum.annotate({ description: "Relationship type from the source issue's perspective" }),
})

export const DeleteIssueLinkSchema = Schema.Struct({
  id: UuidSchema.annotate({ description: 'UUID of the link to delete' }),
})

export const ListIssueLinksSchema = Schema.Struct({
  issueId: Schema.String.annotate({ description: 'UUID of the issue, or a ref like PROJ-42' }),
})
