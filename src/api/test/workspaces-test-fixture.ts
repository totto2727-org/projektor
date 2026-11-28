import { seedFixture, seedUserToken, authHeaders } from './helpers.ts'
import { fetchNativeMcpTool } from './native-fetch.ts'
import type { McpToolRequest } from './native-fetch.ts'
import { RpcTextResponse, readNativeJson } from './response-json.ts'

export const callMcpTool = async function callMcpTool(
  workspaceId: string,
  params: McpToolRequest,
  headers: Record<string, string>,
): Promise<typeof RpcTextResponse.Type> {
  const response = await fetchNativeMcpTool(workspaceId, params, headers)
  return readNativeJson(response, RpcTextResponse)
}

export const mcpCall = async function mcpCall(
  workspaceId: string,
  params: McpToolRequest,
  headers: Record<string, string>,
): Promise<unknown> {
  const response = await fetchNativeMcpTool(workspaceId, params, headers)
  return response.json()
}

interface WorkspaceMcpFixture {
  slug: string
  userHeaders: Record<string, string>
  userId: string
  userToken: string
  workspaceId: string
}

export interface WorkspaceMcpTestContext {
  workspaceFixture: WorkspaceMcpFixture
}

export const initializeWorkspaceMcp = async (context: WorkspaceMcpTestContext): Promise<void> => {
  const fixture = await seedFixture({ role: 'owner' })
  const workspaceId = fixture.workspace.id
  const { slug } = fixture.workspace
  const userId = fixture.user.id
  const userToken = await seedUserToken(fixture.user.id)
  const userHeaders = authHeaders(userToken, slug)
  context.workspaceFixture = { slug, userHeaders, userId, userToken, workspaceId }
}
