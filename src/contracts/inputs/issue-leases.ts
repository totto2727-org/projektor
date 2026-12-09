import { Schema } from 'effect'

import { BooleanQuerySchema, UuidSchema, structInOrder } from './common.ts'

export const ClaimIssueSchema = structInOrder([
  ['issueId', UuidSchema.annotate({ description: 'Issue UUID to lease' })],
  // PROJ-894: optional when the calling credential owns exactly one live agent session
  // (services/agent-identity.ts resolves it); otherwise the caller must pass it.
  [
    'agentId',
    Schema.optionalKey(
      UuidSchema.annotate({
        description:
          'Agent session UUID acquiring the lease (must be live). Optional when this credential has exactly one live session; fleets sharing a credential must pass it',
      }),
    ),
  ],
])

export const ReleaseIssueSchema = structInOrder([
  ['issueId', UuidSchema.annotate({ description: 'Issue UUID to release' })],
  // Restrict the release to a lease held by this agent session (optional).
  [
    'agentId',
    Schema.optionalKey(
      UuidSchema.annotate({ description: 'Only release if the lease is held by this agent session (optional)' }),
    ),
  ],
])

/*
 * PROJ-932: projectId accepts a UUID or a project key (e.g. "PROJ"), resolved the same
 * way list_issues resolves its projectId filter. includeStale restores the pre-PROJ-932
 * behaviour of returning every unreleased lease regardless of session health.
 */
export const ListIssueLeasesSchema = structInOrder([
  ['issueId', Schema.optionalKey(UuidSchema.annotate({ description: 'Filter to leases on this issue (optional)' }))],
  [
    'agentId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Filter to leases held by this agent (optional)' })),
  ],
  [
    'projectId',
    Schema.optionalKey(
      Schema.String.annotate({
        description: 'Filter to leases on issues in this project — UUID or project key (optional)',
      }),
    ),
  ],
  [
    'includeStale',
    Schema.optionalKey(
      BooleanQuerySchema.annotate({
        description: 'Include leases whose agent session has ended or gone stale (default: false — live entries only)',
      }),
    ),
  ],
])
