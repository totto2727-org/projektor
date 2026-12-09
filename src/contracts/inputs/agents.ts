import { Schema } from 'effect'

import { BooleanQuerySchema, StatusSchema, UuidSchema, structInOrder } from './common.ts'
import { CompletionReportSchema } from './issues.ts'

const MAX_AGENT_NAME_LENGTH = 200
const MAX_PATH_LENGTH = 400
const MAX_START_WORK_PATHS = 100

const AgentName = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_AGENT_NAME_LENGTH)).annotate({
  description: 'Display name for the agent session (max 200)',
})
const StartWorkPath = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_PATH_LENGTH))
const StartWorkPaths = Schema.Array(StartWorkPath)
  .check(Schema.isMaxLength(MAX_START_WORK_PATHS))
  .annotate({ description: 'File paths to claim alongside the issue (optional)' })

export const RegisterAgentSchema = structInOrder([
  [
    'issueId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Issue UUID to link this session to (optional)' })),
  ],
  ['name', AgentName],
])

/*
 * PROJ-894: `id` may be omitted when the calling credential owns exactly one agent
 * session — see services/agent-identity.ts. Fleets sharing a credential must pass it.
 */
export const AgentSessionIdSchema = Schema.Struct({
  id: Schema.optionalKey(
    UuidSchema.annotate({
      description:
        'Agent session UUID. Optional when this credential has exactly one agent session; fleets sharing a credential must pass it',
    }),
  ),
})

/*
 * PROJ-932: projectId accepts a UUID or a project key, resolved the same way list_issues
 * resolves its projectId filter. includeStale includes stale active sessions but
 * never ended ones.
 */
export const ListActiveAgentsSchema = structInOrder([
  ['issueId', Schema.optionalKey(UuidSchema.annotate({ description: 'Filter by issue UUID (optional)' }))],
  [
    'projectId',
    Schema.optionalKey(
      Schema.String.annotate({
        description:
          'Filter to sessions linked to an issue in this project — UUID or project key. ' +
          'A session with no issue link is excluded when this is given (optional)',
      }),
    ),
  ],
  [
    'includeStale',
    Schema.optionalKey(
      BooleanQuerySchema.annotate({
        description:
          'Include active sessions that have stopped heartbeating (default: false — live entries only). Never includes ended sessions.',
      }),
    ),
  ],
])

// PROJ-929: register + claim_issue + claim_files + post_message in one atomic call.
// `issue` (not `issueId`) and `name` match the AC's literal parameter names.
export const StartWorkSchema = structInOrder([
  ['issue', UuidSchema.annotate({ description: 'Issue UUID to claim' })],
  ['paths', Schema.optionalKey(StartWorkPaths)],
  ['name', AgentName],
])

/*
 * PROJ-929: optionally transitions the issue via the existing update path (so
 * completion-report rules apply unchanged), then releases everything the session
 * holds and ends it — same effect as release_issue + release_files + end_agent.
 */
export const FinishWorkSchema = structInOrder([
  ['sessionId', UuidSchema.annotate({ description: 'Agent session UUID to end' })],
  ['issue', UuidSchema.annotate({ description: 'Issue UUID to optionally transition' })],
  [
    'completionReport',
    Schema.optionalKey(
      CompletionReportSchema.annotate({
        description:
          'Completion report, required by the review gate in the same cases update_issue requires it (optional)',
      }),
    ),
  ],
  ['status', Schema.optionalKey(StatusSchema.annotate({ description: 'New status for the issue (optional)' }))],
])
