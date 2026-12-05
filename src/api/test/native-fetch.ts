import { exports as workerExports } from 'cloudflare:workers'
import { Predicate } from 'effect'
import { McpProtocol } from 'effect/ai'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { FieldEntries } from '#contracts/ordered-fields.ts'

export const fetchNativeApi: Fetcher['fetch'] = async (request, init) => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- api.worker.ts is this project's main, but Cloudflare.GlobalProps would also type other Worker entrypoints.
  const { default: api } = workerExports as { default: Fetcher }
  return api.fetch(request, init)
}

export const requestOptionsWithBody = function requestOptionsWithBody(
  method: RequestInit['method'],
  headers: RequestInit['headers'],
  body: RequestInit['body'],
): RequestInit {
  return { body, headers, method }
}

export const stringifyOrderedFields = function stringifyOrderedFields(fields: FieldEntries): string {
  return JSON.stringify(fieldsInOrder(fields))
}

export interface McpToolRequest {
  arguments: unknown
  name: string
}

export const nativeMcpRequest = (method: string, params: unknown, headers: HeadersInit = {}): RequestInit => {
  const version = McpProtocol.v2026_07_28.protocolVersion
  const fields = Predicate.isObject(params) ? params : {}
  const requestHeaders = new Headers(headers)
  requestHeaders.set('Accept', 'application/json, text/event-stream')
  requestHeaders.set('Content-Type', 'application/json')
  requestHeaders.set('MCP-Protocol-Version', version)
  requestHeaders.set('Mcp-Method', method)
  if (Predicate.isString(fields.name)) {
    requestHeaders.set('Mcp-Name', fields.name)
  }
  return requestOptionsWithBody(
    'POST',
    requestHeaders,
    JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method,
      params: {
        ...fields,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': version,
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  )
}

export const fetchNativeMcpTool = async function fetchNativeMcpTool(
  workspaceId: string,
  params: McpToolRequest,
  headers: Record<string, string>,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/mcp/${workspaceId}`, nativeMcpRequest('tools/call', params, headers))
}
