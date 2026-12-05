import { String, Schema } from 'effect'
import { beforeEach, describe, expect, test } from 'vite-plus/test'

import { asciiCaseInsensitivePattern } from '#contracts/ascii-case.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, seedFixture, seedUserToken, seedWorkspaceRoles, toolError } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi, fetchNativeMcpTool, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

// ---------------------------------------------------------------------------
// PROJ-79 §4: MCP error contract
// ---------------------------------------------------------------------------

type McpRequestAuth = Readonly<{ headers: Record<string, string>; workspaceId: string }>

interface McpErrorTestContext {
  requestAuth: McpRequestAuth
}

interface McpErrorReply {
  error?: { code: number; message: string }
  id: unknown
  jsonrpc: string
  result?: { isError?: boolean }
}

const requestTool = async function requestTool(
  { headers, workspaceId }: McpRequestAuth,
  name: string,
  args: unknown,
): Promise<McpErrorReply> {
  const response = await fetchNativeMcpTool(workspaceId, { arguments: args, name }, headers)
  return response.json()
}

// A service failure is a successful JSON-RPC response whose result is a tool error.
const expectToolError = function expectToolError(resp: McpErrorReply, code: string): ReturnType<typeof toolError> {
  expect('error' in resp).toBe(false)
  expect(resp.result?.isError).toBe(true)
  const err = toolError(resp)
  expect(err?.code).toBe(code)
  return err
}

type McpOwnerData = Readonly<{
  ownerHeaders: Record<string, string>
  slug: string
  workspaceId: string
}>

const seedMcpOwner = async function seedMcpOwner(): Promise<McpOwnerData> {
  const fixture = await seedFixture({ role: 'owner' })
  const workspaceId = fixture.workspace.id
  const { slug } = fixture.workspace
  const ownerHeaders = authHeaders(fixture.token, slug)
  return { ownerHeaders, slug, workspaceId }
}

const rejectUnknownWorkspace = async (): Promise<void> => {
  await seedMcpOwner()
  const fixture = await seedFixture()
  const missingId = await runTestEffect(fixtureUuid)
  const missingSlug = `nonexistent-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`
  const res = await fetchNativeApi(
    `http://localhost/mcp/${missingId}`,
    requestOptionsWithBody(
      'POST',
      {
        // Valid token but X-Workspace-Slug points to a non-existent workspace
        Authorization: `Bearer ${fixture.token}`,
        'X-Workspace-Slug': missingSlug,
        'Content-Type': 'application/json',
      },
      JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list', params: {} }),
    ),
  )
  expect(res.status).toBe(404)
}

const handleNonObjectParams = async (): Promise<void> => {
  const { ownerHeaders, workspaceId } = await seedMcpOwner()
  const res = await fetchNativeApi(
    `http://localhost/mcp/${workspaceId}`,
    requestOptionsWithBody(
      'POST',
      ownerHeaders,
      JSON.stringify({
        id: 4,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: 'not-an-object',
      }),
    ),
  )
  // Any 2xx or 4xx is acceptable — the server must not crash (500)
  expect(res.status).not.toBe(500)
}

describe('covers PROJ-79: MCP error contract — serviceErr → tool error codes', () => {
  beforeEach<McpErrorTestContext>(async (context) => {
    const fixture = await seedFixture({ role: 'owner' })
    const { id: workspaceId, slug } = fixture.workspace
    const headers = authHeaders(await seedUserToken(fixture.user.id), slug)
    context.requestAuth = { headers, workspaceId }
  })

  test<McpErrorTestContext>('covers ValidationError (e.g. empty wiki title) maps to a validation tool error', async ({
    requestAuth,
  }) => {
    expect.hasAssertions()
    const resp = await requestTool(requestAuth, 'create_wiki_page', { title: '', content: 'body' })
    expectToolError(resp, 'validation')
  })

  test<McpErrorTestContext>('covers NotFoundError (unknown issue id) maps to a not_found tool error', async ({
    requestAuth,
  }) => {
    const resp = await requestTool(requestAuth, 'get_issue', { id: await runTestEffect(fixtureUuid) })
    const err = expectToolError(resp, 'not_found')
    expect(err?.message).toMatch(/not found/iu)
  })

  // ForbiddenError (triggered by viewer calling a restricted tool)
  test('covers ForbiddenError maps to a forbidden tool error', async () => {
    expect.hasAssertions()
    const roles = await seedWorkspaceRoles()
    const viewerHeaders = authHeaders(roles.viewer.token, roles.workspace.slug)
    const resp = await requestTool({ headers: viewerHeaders, workspaceId: roles.workspace.id }, 'create_task_type', {
      key: 'epic',
      name: 'Epic',
    })
    expectToolError(resp, 'forbidden')
  })

  // ConflictError (duplicate workspace slug)
  test<McpErrorTestContext>('covers ConflictError (duplicate workspace slug) maps to a conflict tool error', async ({
    requestAuth,
  }) => {
    // Create workspace with a slug
    await requestTool(requestAuth, 'create_workspace', { slug: 'conflict-slug', name: 'First' })
    // Create again with same slug → ConflictError
    const resp = await requestTool(requestAuth, 'create_workspace', { slug: 'conflict-slug', name: 'Second' })
    const err = expectToolError(resp, 'conflict')
    expect(err?.message).toMatch(asciiCaseInsensitivePattern('slug already taken'))
  })
})

describe('covers PROJ-79: MCP protocol validation', () => {
  test('wrong jsonrpc version returns HTTP 400 with error code -32600', async () => {
    const { ownerHeaders, workspaceId } = await seedMcpOwner()
    const res = await fetchNativeApi(
      `http://localhost/mcp/${workspaceId}`,
      requestOptionsWithBody(
        'POST',
        ownerHeaders,
        stringifyOrderedFields([
          // Wrong version
          ['jsonrpc', '1.0'],
          ['id', 1],
          ['method', 'tools/list'],
          ['params', {}],
        ]),
      ),
    )
    expect(res.status).toBe(400)
    const body = await readNativeJson(res, Schema.Struct({ error: Schema.Struct({ code: Schema.Number }) }))
    expect(body.error.code).toBe(-32_600)
  })

  test('unknown method returns JSON-RPC error -32601', async () => {
    const { ownerHeaders, workspaceId } = await seedMcpOwner()
    const res = await fetchNativeApi(
      `http://localhost/mcp/${workspaceId}`,
      requestOptionsWithBody(
        'POST',
        ownerHeaders,
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'foo/bar', params: {} }),
      ),
    )
    const body = await readNativeJson(res, Schema.Struct({ error: Schema.Struct({ code: Schema.Number }) }))
    expect(body.error.code).toBe(-32_601)
  })

  test('unknown tool name returns JSON-RPC error -32601 with tool name in message', async () => {
    const { ownerHeaders, workspaceId } = await seedMcpOwner()
    const res = await fetchNativeApi(
      `http://localhost/mcp/${workspaceId}`,
      requestOptionsWithBody(
        'POST',
        ownerHeaders,
        JSON.stringify({
          id: 3,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: {}, name: 'no_such_tool' },
        }),
      ),
    )
    const body = await readNativeJson(
      res,
      Schema.Struct({ error: Schema.Struct({ code: Schema.Number, message: Schema.String }) }),
    )
    expect(body.error.code).toBe(-32_601)
    expect(body.error.message).toContain('no_such_tool')
  })

  test('unknown workspace slug returns 404 from workspaceMiddleware', async () => {
    expect.hasAssertions()
    await rejectUnknownWorkspace()
  })

  test('non-object params on tools/call is handled without crashing', async () => {
    expect.hasAssertions()
    await handleNonObjectParams()
  })

  test('missing id field is handled (server echoes null/undefined id without crashing)', async () => {
    const { ownerHeaders, workspaceId } = await seedMcpOwner()
    const res = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, {
      method: 'POST',
      headers: ownerHeaders,
      // No "id" field in the request body
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: {} }),
    })
    // Server must respond with a valid JSON-RPC structure and not crash
    expect(res.status).not.toBe(500)
    const body = await readNativeJson(res, Schema.Struct({ jsonrpc: Schema.String }))
    expect(body.jsonrpc).toBe('2.0')
  })
})
