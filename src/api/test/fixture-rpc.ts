import { Predicate, Schema } from 'effect'

import type { ToolErrorBody } from '#api/mcp/error-adapter.ts'

export type { ToolErrorBody } from '#api/mcp/error-adapter.ts'

const messages = Schema.mutable(Schema.Array(Schema.String))
const errorBody = Schema.Struct({
  code: Schema.Literals(['not_found', 'forbidden', 'conflict', 'validation', 'payload_too_large', 'rate_limited']),
  message: Schema.String,
  fields: Schema.optional(Schema.Record(Schema.String, messages)),
  hint: Schema.optional(Schema.String),
  details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})
const isErrorBody = Schema.is(errorBody)

export interface JsonRpcResult<T = unknown> {
  jsonrpc: '2.0'
  id: unknown
  result: T
}
export interface JsonRpcError {
  jsonrpc: '2.0'
  id: unknown
  error: { code: number; message: string; data?: unknown }
}

/**
 * The `{error}` body of a failed tools/call, given the parsed JSON-RPC response, or
 * `undefined` when the call succeeded or failed as a JSON-RPC protocol error (check
 * `.error` on the response for that).
 *
 * @param {unknown} response - The parsed JSON-RPC response.
 * @returns {ToolErrorBody | undefined} The tool error or `undefined` if the response has no tool error text.
 */
export const toolError = function toolError(response: unknown): ToolErrorBody | undefined {
  if (!Predicate.hasProperty(response, 'result')) {
    return undefined
  }
  const { result } = response
  if (
    !Predicate.hasProperty(result, 'isError') ||
    result.isError !== true ||
    !Predicate.hasProperty(result, 'content')
  ) {
    return undefined
  }
  const first: unknown = globalThis.Array.isArray(result.content) ? result.content[0] : undefined
  if (!Predicate.hasProperty(first, 'text') || !Predicate.isString(first.text)) {
    return undefined
  }
  const payload: unknown = JSON.parse(first.text)
  return Predicate.hasProperty(payload, 'error') && isErrorBody(payload.error) ? payload.error : undefined
}
