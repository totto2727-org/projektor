import type { Effect } from 'effect'

import type { ApiServiceCtx } from '#api/services/types.ts'
import type { MCPToolAnnotations } from '#types'

/** External MCP handlers shape protocol data and invoke named Core operations. */
export interface MCPTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: MCPToolAnnotations
  handler: (input: Readonly<Record<string, unknown>>, ctx: ApiServiceCtx) => Effect.Effect<unknown, unknown>
}
