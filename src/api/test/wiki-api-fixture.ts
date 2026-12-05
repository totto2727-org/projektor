import type { Schema } from 'effect'
import { assert } from 'vite-plus/test'

import { authHeaders, seedFixture } from './helpers.ts'
import type { JsonRpcResult, JsonRpcError } from './helpers.ts'
import { fetchNativeApi, fetchNativeMcpTool } from './native-fetch.ts'
import type { McpToolRequest } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, IdListResponse, parseNativeMcpText } from './response-json.ts'

export const mcpCall = async function mcpCall<T>(
  workspaceId: string,
  request: McpToolRequest,
  headers: Record<string, string>,
): Promise<JsonRpcResult<T> | JsonRpcError> {
  const res = await fetchNativeMcpTool(workspaceId, request, headers)
  return res.json()
}

export const isMcpError = function isMcpError(rpcResult: JsonRpcResult | JsonRpcError): boolean {
  return 'error' in rpcResult
}

export const mcpData = function mcpData<S extends Schema.Constraint>(
  rpc: JsonRpcResult<{ content: { text: string }[] }> | JsonRpcError,
  shape: S,
): S['Type'] {
  if ('error' in rpc) {
    assert.fail(`MCP error: ${rpc.error.message}`)
  }
  return parseNativeMcpText(rpc.result.content[0].text, shape)
}

/*
 * PROJ-238: the test env's RATE_LIMIT_API_MAX is 5 req/window (vite.config.ts), and
 * many describe blocks below fire more than that against one token — reset the counter
 * before every request.
 */
export const resetRateLimitAndFetch = async function resetRateLimitAndFetch(
  url: string,
  opts?: RequestInit,
): Promise<Response> {
  await resetRateLimits()
  return fetchNativeApi(url, opts)
}

export const resetRateLimitAndMcpCall = async function resetRateLimitAndMcpCall<T>(
  { workspaceId, token, slug }: WikiWorkspaceFixture,
  request: McpToolRequest,
): Promise<JsonRpcError | JsonRpcResult<T>> {
  await resetRateLimits()
  return mcpCall<T>(workspaceId, request, authHeaders(token, slug))
}

export const seedWorkspaceFixture = async function seedWorkspaceFixture(): Promise<{
  token: string
  slug: string
  workspaceId: string
  userId: string
  userEmail: string
}> {
  const fixture = await seedFixture()
  return {
    userId: fixture.user.id,
    userEmail: fixture.user.email,
    token: fixture.token,
    slug: fixture.workspace.slug,
    workspaceId: fixture.workspace.id,
  }
}

export interface WikiWorkspaceFixture {
  slug: string
  token: string
  workspaceId: string
}

export const seedWikiAdminWorkspaceFixture = async function seedWikiAdminWorkspaceFixture(): Promise<
  WikiWorkspaceFixture & { userId: string }
> {
  /*
   * Admin: deleteWikiPage/undeleteWikiPage/purgeExpiredWikiPages on a workspace-level
   * page all require admin/owner (requireWikiDelete / isWorkspaceAdmin).
   */
  const fixture = await seedFixture({ role: 'admin' })
  return {
    slug: fixture.workspace.slug,
    token: fixture.token,
    userId: fixture.user.id,
    workspaceId: fixture.workspace.id,
  }
}

export const stringifyDraftWithoutBaseRevision = function stringifyDraftWithoutBaseRevision(
  title: string,
  content: string,
): string {
  // oxlint-disable-next-line unicorn/no-null -- The draft payload explicitly records that the editor started without a base revision.
  return JSON.stringify({ title, content, baseRevisionId: null })
}

export const readWikiBaseRevision = async function readWikiBaseRevision(
  pageSlug: string,
  headers: Record<string, string>,
): Promise<string | null> {
  const response = await resetRateLimitAndFetch(`http://localhost/api/wiki/${pageSlug}/revisions`, { headers })
  const revisions = await readNativeJson(response, IdListResponse)
  // oxlint-disable-next-line unicorn/no-null -- Both wiki draft and patch JSON encode an empty revision history as a null base ID.
  return revisions[0]?.id ?? null
}

export const postWikiPage = async function postWikiPage(
  payload: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<Response> {
  return fetchNativeApi('http://localhost/api/wiki', { body: JSON.stringify(payload), headers, method: 'POST' })
}

export type WikiCase = [title: string, run: () => Promise<void>]
