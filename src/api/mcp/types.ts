import type { Effect } from 'effect'

import type { ApiServiceCtx } from '#api/services/types.ts'
import type { MCPTool as DomainMcpTool } from '#types'

/** External MCP handlers shape protocol data and invoke named Core operations. */
export interface MCPTool extends Omit<DomainMcpTool, 'handler'> {
  handler: (
    input: Readonly<Record<string, unknown>>,
    ctx: ApiServiceCtx,
  ) => Promise<unknown> | Effect.Effect<unknown, unknown>
}

export type { ApiServiceCtx as PluginContext } from '#api/services/types.ts'
