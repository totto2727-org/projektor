import { Schema } from 'effect'

import { authHeaders, seedFixture, seedGroupGrant, seedProject } from '#api/test/helpers.ts'
import type { JsonRpcError, JsonRpcResult } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { RecordItemsResponse, RpcTextResponse, readNativeJson } from '#api/test/response-json.ts'

type TestData = Readonly<{
  headers: Record<string, string>
  projectId: string
  slug: string
  token: string
  workspaceId: string
}>

export const seedTestData = async function seedTestData(): Promise<TestData> {
  const fixture = await seedFixture()
  const { token } = fixture
  const { slug } = fixture.workspace
  const workspaceId = fixture.workspace.id
  const headers = authHeaders(token, slug)
  const project = await seedProject(workspaceId)
  const projectId = project.id
  await seedGroupGrant(workspaceId, fixture.user.id, projectId)
  return { headers, projectId, slug, token, workspaceId }
}

export const mcpFetch = async function mcpFetch(
  { workspaceId, headers }: Pick<TestData, 'workspaceId' | 'headers'>,
  { method, params }: Readonly<{ method: string; params: unknown }>,
  query = '',
): Promise<Response> {
  return fetchNativeApi(
    `http://localhost/mcp/${workspaceId}${query}`,
    requestOptionsWithBody('POST', headers, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })),
  )
}

export const mcpCall = async function mcpCall(
  workspaceId: string,
  params: unknown,
  headers: Record<string, string>,
): Promise<JsonRpcResult | JsonRpcError> {
  const response = await mcpFetch({ workspaceId, headers }, { method: 'tools/call', params })
  return response.json()
}
const toolName = Schema.Struct({ name: Schema.String })
export const listResult = Schema.Struct({ result: Schema.Struct({ tools: Schema.Array(toolName) }) })
export const callMcpTool = async function callMcpTool(
  workspaceId: string,
  params: unknown,
  headers: Record<string, string>,
): Promise<typeof RpcTextResponse.Type> {
  const response = await mcpFetch({ workspaceId, headers }, { method: 'tools/call', params })
  return readNativeJson(response, RpcTextResponse)
}

const rankedIssue = Schema.Struct({ _score: Schema.Number, title: Schema.String })
export const rankedIssues = Schema.Struct({ issues: Schema.Array(rankedIssue) })
const scoreBreakdown = Schema.Struct({
  centrality: Schema.Number,
  priority: Schema.Number,
  story_points: Schema.Number,
})
const rankedIssueDetails = Schema.Struct({ ...rankedIssue.fields, _score_breakdown: scoreBreakdown })
export const rankedDetails = Schema.Struct({ issues: Schema.Array(rankedIssueDetails) })
const IssuePageCursor = Schema.Union([Schema.Number, Schema.Null])
export const IssuePageResponse = Schema.Struct({
  ...RecordItemsResponse.fields,
  next: Schema.optional(Schema.String),
  nextCursor: Schema.optional(IssuePageCursor),
})
