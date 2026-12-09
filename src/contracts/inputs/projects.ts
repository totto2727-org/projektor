import { Effect, Predicate, Schema, SchemaTransformation } from 'effect'

import { MAX_PROJECT_DESCRIPTION_LENGTH, MAX_PROJECT_NAME_LENGTH } from '#contracts/project-limits.ts'

import { BooleanQuerySchema, UuidSchema, fieldIssue, structInOrder } from './common.ts'

const MAX_KEY_LENGTH = 10
const MIN_AGENT_WIP_LIMIT = 1
const MAX_AGENT_WIP_LIMIT = 100
const MIN_ACTIVITY_PAGE_SIZE = 1
const MAX_ACTIVITY_PAGE_SIZE = 200
const DEFAULT_ACTIVITY_PAGE_SIZE = 50

const ProjectName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_PROJECT_NAME_LENGTH))
const ProjectKeyRaw = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_KEY_LENGTH),
  /*
   * PROJ-440: no leading digit, so KEY-NUMBER issue refs (ISSUE_REF_PATTERN in
   * services/issues.ts) stay unambiguous.
   */
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9]*$/u, {
    message: 'Invalid string: must match pattern /^[A-Z][A-Z0-9]*$/i',
  }),
)
const ProjectKey = ProjectKeyRaw.pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform({
      decode: (key) => key.toUpperCase(),
      encode: (key) => key,
    }),
  ),
)
const ProjectDescription = Schema.String.check(Schema.isMaxLength(MAX_PROJECT_DESCRIPTION_LENGTH))
const AgentWipLimit = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(MIN_AGENT_WIP_LIMIT),
  Schema.isLessThanOrEqualTo(MAX_AGENT_WIP_LIMIT),
).annotate({ description: 'Project override for the agent work-in-progress limit (1-100)' })
const ClearAgentWipLimit = Schema.Tuple([Schema.Literal('agentWipLimit')])
const ActivityLimit = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(MIN_ACTIVITY_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_ACTIVITY_PAGE_SIZE),
)
  .annotate({ description: 'Maximum number of events to return (default 50, max 200)' })
  .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_ACTIVITY_PAGE_SIZE)))

export const ListProjectsOptionsSchema = Schema.Struct({
  includeArchived: Schema.optionalKey(
    BooleanQuerySchema.annotate({ description: 'Include archived projects in the results (default false)' }),
  ),
})

export const CreateProjectSchema = structInOrder([
  ['name', ProjectName.annotate({ description: 'Project name, max 100 characters' })],
  ['key', ProjectKey.annotate({ description: 'Short uppercase identifier, e.g. PROJ (max 10 chars, A-Z0-9)' })],
  [
    'description',
    Schema.optionalKey(ProjectDescription.annotate({ description: 'Optional description, max 500 characters' })),
  ],
  ['agentWipLimit', Schema.optionalKey(AgentWipLimit)],
])

export const UpdateProjectFields = structInOrder([
  ['name', Schema.optionalKey(ProjectName.annotate({ description: 'New project name' }))],
  ['key', Schema.optionalKey(ProjectKey)],
  ['description', Schema.optionalKey(ProjectDescription.annotate({ description: 'New description' }))],
  ['agentWipLimit', Schema.optionalKey(AgentWipLimit)],
  ['archived', Schema.optionalKey(Schema.Boolean.annotate({ description: 'Archive (true) or unarchive (false)' }))],
  [
    'clear',
    Schema.optionalKey(
      ClearAgentWipLimit.annotate({
        description: 'Restore the default agent WIP limit instead of setting an override',
      }),
    ),
  ],
])

export const UpdateProjectSchema = UpdateProjectFields.check(
  Schema.makeFilter((input) =>
    Object.values(input).some((value) => Predicate.isNotNullish(value)) ? undefined : 'Nothing to update',
  ),
  Schema.makeFilter(({ clear, agentWipLimit }) =>
    clear && Predicate.isNotNullish(agentWipLimit)
      ? fieldIssue('clear', 'Agent WIP limit cannot be set and cleared in the same update')
      : undefined,
  ),
)

export const ListProjectActivitySchema = structInOrder([
  ['projectId', UuidSchema.annotate({ description: 'The project UUID to fetch activity for' })],
  [
    'since',
    Schema.optionalKey(
      Schema.Int.annotate({ description: 'Unix timestamp - only return events created at or after this time' }),
    ),
  ],
  ['limit', ActivityLimit],
])
