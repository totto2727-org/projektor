import { Array, Predicate, Schema } from 'effect'
import { expect } from 'vite-plus/test'

import { authHeaders, seedFixture, seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, fetchNativeMcpTool } from '#api/test/native-fetch.ts'
import { IdResponse, parseNativeMcpText, readNativeJson, RpcTextResponse } from '#api/test/response-json.ts'
import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_CREATED, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

export const Agent = Schema.Literals(['AgentA', 'AgentB'])
export const Issue = Schema.Literals(['Issue1', 'Issue2'])
export const PathSet = Schema.Literals(['PathX', 'PathY', 'BothPaths'])
export const SinglePath = Schema.Literals(['OnlyX', 'OnlyY'])
export const Principal = Schema.Literals(['Home', 'Away'])
export const Scope = Schema.Literals(['WorkspaceInbox', 'IssueInbox'])

export const AgentListResponse = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String, live: Schema.Boolean, status: Schema.String })),
})
export const LeaseListResponse = Schema.Struct({
  items: Schema.Array(Schema.Struct({ issueId: Schema.String, agentSessionId: Schema.String, live: Schema.Boolean })),
})
const FileClaimItem = Schema.Struct({
  path: Schema.String,
  issueId: Schema.String,
  agentId: Schema.optional(Schema.String),
  live: Schema.Boolean,
})
export const FileClaimListResponse = Schema.Struct({
  items: Schema.Array(FileClaimItem),
})
export const MessageListResponse = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String, scope: Schema.String, body: Schema.String })),
  nextCursor: Schema.optional(Schema.String),
})
export const ErrorBody = Schema.Struct({ error: Schema.optional(Schema.String) })
export const StartWorkResponse = Schema.Struct({
  sessionId: Schema.String,
  lease: Schema.Struct({ issueId: Schema.String, agentSessionId: Schema.String }),
  claimedFiles: Schema.Array(Schema.Struct({ path: Schema.String })),
})
export const ReleaseFilesResponse = Schema.Struct({
  count: Schema.Number,
  released: Schema.Array(Schema.Struct({ path: Schema.String })),
})
export const ClaimFilesResponse = Schema.Struct({
  created: Schema.Array(Schema.Struct({ path: Schema.String })),
  overridden: Schema.Array(Schema.Struct({ path: Schema.String })),
  reclaimed: Schema.Array(Schema.Struct({ path: Schema.String })),
})
export const LeaseResponse = Schema.Struct({
  issueId: Schema.String,
  agentSessionId: Schema.String,
})
export const OkResponse = Schema.Struct({ ok: Schema.Boolean })

export const pathX = 'src/coord-x.ts'
export const pathY = 'src/coord-y.ts'
export const singleWipLimit = 1
export const oneItem = 1

export interface Fixture {
  workspaceId: string
  awayWorkspaceId: string
  projectId: string
  issue1Id: string
  issue2Id: string
  headers: Record<typeof Principal.Type, ReturnType<typeof authHeaders>>
  agents: Record<typeof Agent.Type, string | undefined>
  ended: Record<typeof Agent.Type, boolean>
}

export interface RequestOptions {
  method?: string
  body?: unknown
  caller?: typeof Principal.Type
}

export const request = async (
  fixture: Fixture,
  path: string,
  { method = 'GET', body, caller = 'Home' }: RequestOptions = {},
): Promise<Response> =>
  fetchNativeApi(`http://localhost${path}`, {
    method,
    headers: fixture.headers[caller],
    body: Predicate.isNullish(body) ? undefined : JSON.stringify(body),
  })

export interface McpCall {
  workspaceId: string
  headers: Record<string, string>
  name: string
  args: Record<string, unknown>
}

export const callMcpJson = async <T extends Schema.Decoder<unknown>>(call: McpCall, schema: T): Promise<T['Type']> => {
  const response = await fetchNativeMcpTool(call.workspaceId, { name: call.name, arguments: call.args }, call.headers)
  expect(response.status).toBe(HTTP_OK)
  const { result } = await readNativeJson(response, RpcTextResponse)
  return parseNativeMcpText(result.content[0].text, schema)
}

const createFixtureIssue = async (
  headers: Record<string, string>,
  projectId: string,
  title: string,
): Promise<string> => {
  const response = await fetchNativeApi('http://localhost/api/issues', {
    method: 'POST',
    headers,
    body: JSON.stringify({ projectId, title }),
  })
  expect(response.status).toBe(HTTP_CREATED)
  const { id } = await readNativeJson(response, IdResponse)
  return id
}

export const seed = async (): Promise<Fixture> => {
  const home = await seedProjectFixture({ role: 'owner' })
  const away = await seedFixture({ role: 'owner' })
  const homeHeaders = authHeaders(home.token, home.slug)
  const awayHeaders = authHeaders(away.token, away.workspace.slug)

  const patch = await fetchNativeApi(`http://localhost/api/projects/${home.projectId}`, {
    method: 'PATCH',
    headers: homeHeaders,
    body: JSON.stringify({ agentWipLimit: singleWipLimit }),
  })
  expect(patch.status).toBe(HTTP_OK)

  const issue1Id = await createFixtureIssue(homeHeaders, home.projectId, 'Coordination Issue 1')
  const issue2Id = await createFixtureIssue(homeHeaders, home.projectId, 'Coordination Issue 2')

  return {
    workspaceId: home.workspaceId,
    awayWorkspaceId: away.workspace.id,
    projectId: home.projectId,
    issue1Id,
    issue2Id,
    headers: { Home: homeHeaders, Away: awayHeaders },
    agents: { AgentA: undefined, AgentB: undefined },
    ended: { AgentA: false, AgentB: false },
  }
}

export const issueIdFor = (fixture: Fixture, issue: typeof Issue.Type): string =>
  issue === 'Issue1' ? fixture.issue1Id : fixture.issue2Id

export const scopeStringFor = (fixture: Fixture, scope: typeof Scope.Type): string =>
  scope === 'WorkspaceInbox' ? 'workspace' : `issue:${fixture.issue1Id}`

export const pathsForTarget = (target: typeof PathSet.Type): string[] => {
  if (target === 'PathX') {
    return [pathX]
  }
  if (target === 'PathY') {
    return [pathY]
  }
  return [pathX, pathY]
}

const statusOutcomes = new Map<number, string>([
  [HTTP_OK, 'Ok'],
  [HTTP_CREATED, 'Created'],
  [HTTP_CONFLICT, 'Conflict'],
  [HTTP_BAD_REQUEST, 'Invalid'],
  [HTTP_NOT_FOUND, 'Missing'],
])

export const statusOutcome = (status: number): string =>
  statusOutcomes.get(status) ?? `Unexpected HTTP ${String(status)}`

export const homeMcpCall = (fixture: Fixture, name: string, args: Record<string, unknown>): McpCall => ({
  workspaceId: fixture.workspaceId,
  headers: fixture.headers.Home,
  name,
  args,
})

export const hasItems = (items: Readonly<unknown[]>): boolean => Array.isReadonlyArrayNonEmpty(items)
