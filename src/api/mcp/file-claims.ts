import { Schema } from 'effect'

import { claimFiles, listFileClaims, releaseFiles } from '#api/services/file-claims.ts'
import { ClaimFilesSchema, ListFileClaimsSchema, ReleaseFilesSchema } from '#contracts/inputs/file-claims.ts'

import { DESTRUCTIVE, IDEMPOTENT_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

export const fileClaimsTools: MCPTool[] = [
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Claim one or more repo file paths for an issue so the parallel fleet can see what is taken',
    handler(input, ctx) {
      return claimFiles(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ClaimFilesSchema).schema,
    name: 'claim_files',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Release active file claims in the workspace, optionally scoped to an issue',
    handler(input, ctx) {
      return releaseFiles(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ReleaseFilesSchema).schema,
    name: 'release_files',
  },
  {
    annotations: READ,
    description:
      'List active file claims in the workspace, optionally filtered by issue, path or project. ' +
      'Live entries only by default — a claim whose holder has ended, stopped heartbeating, or ' +
      '(for an agentless claim) sat past its TTL is excluded; pass includeStale:true for all. ' +
      'Each entry carries the linked issue\'s ref (e.g. "PROJ-857") as issueRef, and a `live` ' +
      'flag (false when the claim is reclaimable — only possible with includeStale:true).',
    handler(input, ctx) {
      return listFileClaims(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListFileClaimsSchema).schema,
    name: 'list_file_claims',
  },
]
