import { Schema } from 'effect'

import { BooleanQuerySchema, UuidSchema, structInOrder } from './common.ts'

const MAX_PATH_LENGTH = 400
const MAX_CLAIM_PATHS = 100

const ClaimPath = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_PATH_LENGTH))
const ClaimPaths = Schema.NonEmptyArray(ClaimPath)
  .check(Schema.isMaxLength(MAX_CLAIM_PATHS))
  .annotate({ description: 'File paths to claim (1–100 paths, each max 400 chars)' })
const ReleasePaths = Schema.NonEmptyArray(Schema.String).annotate({ description: 'File paths to release' })

export const ClaimFilesSchema = structInOrder([
  ['issueId', UuidSchema.annotate({ description: 'Issue UUID to associate the claims with' })],
  [
    'agentId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Agent session UUID claiming the files (optional)' })),
  ],
  ['paths', ClaimPaths],
  [
    'force',
    Schema.optionalKey(
      Schema.Boolean.annotate({ description: 'When true, steal claims held by other issues/agents (default: false)' }),
    ),
  ],
])

export const ReleaseFilesSchema = structInOrder([
  ['paths', ReleasePaths],
  [
    'issueId',
    Schema.optionalKey(
      UuidSchema.annotate({ description: 'Restrict release to claims held by this issue (optional)' }),
    ),
  ],
])

/*
 * PROJ-932: projectId accepts a UUID or a project key, resolved the same way list_issues
 * resolves its projectId filter. includeStale restores the pre-PROJ-932 behaviour of
 * returning every unreleased claim regardless of holder health.
 */
export const ListFileClaimsSchema = structInOrder([
  ['issueId', Schema.optionalKey(UuidSchema.annotate({ description: 'Filter by issue UUID (optional)' }))],
  [
    'path',
    Schema.optionalKey(
      Schema.String.annotate({
        description: 'Filter by exact file path — shows who holds this file across issues (optional)',
      }),
    ),
  ],
  [
    'projectId',
    Schema.optionalKey(
      Schema.String.annotate({
        description: 'Filter to claims on issues in this project — UUID or project key (optional)',
      }),
    ),
  ],
  [
    'includeStale',
    Schema.optionalKey(
      BooleanQuerySchema.annotate({
        description:
          'Include claims whose holder has ended, gone stale, or (agentless) passed its TTL (default: false — live entries only)',
      }),
    ),
  ],
])
