import { Schema } from 'effect'

import { env } from '#api/test/fixture-api.ts'
import type { McpToolRequest } from '#api/test/native-fetch.ts'
import { fetchNativeMcpTool } from '#api/test/native-fetch.ts'

export const raiseCatalogRateLimit = function raiseCatalogRateLimit(): () => void {
  const previous = env.RATE_LIMIT_API_MAX
  env.RATE_LIMIT_API_MAX = '10000'
  return () => {
    env.RATE_LIMIT_API_MAX = previous
  }
}
/*
 * PROJ-920: MCP arguments are validated against each tool's inputSchema (types, enums,
 * lengths, required) before the handler runs, so a wrongly-typed argument is a validation
 * tool error naming the field — never a handler crash surfacing as an internal error.
 */

export type ArgumentSchema = Record<string, unknown>

const propertySchema = Schema.Record(Schema.String, Schema.Unknown)
export const inputSchema = Schema.Struct({
  properties: Schema.optional(Schema.Record(Schema.String, propertySchema)),
  required: Schema.optional(Schema.Array(Schema.String)),
})
export const rpc = async function rpc(
  workspaceId: string,
  headers: Record<string, string>,
  params: McpToolRequest,
): Promise<unknown> {
  const response = await fetchNativeMcpTool(workspaceId, params, headers)
  return response.json()
}
