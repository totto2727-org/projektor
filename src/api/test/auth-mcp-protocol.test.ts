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
  expect(res.status).toBe(200)
  await expect(res.json()).resolves.toStrictEqual({
    jsonrpc: '2.0',
    id: 4,
    error: { code: -32_602, message: 'Invalid params: `name` is required' },
  })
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

describe('authentication before MCP JSON-RPC decoding', () => {
  test('authenticates before parsing malformed JSON', async () => {
    const { ownerHeaders, workspaceId } = await seedMcpOwner()
    const url = `http://localhost/mcp/${workspaceId}`
    const contentType = { 'Content-Type': 'application/json' }
    const body = '{malformed'

    const unauthenticated = await fetchNativeApi(url, requestOptionsWithBody('POST', contentType, body))
    expect(unauthenticated.status).toBe(401)
    expect(unauthenticated.headers.get('WWW-Authenticate')).toContain(
      `resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp/${workspaceId}"`,
    )

    const authenticated = await fetchNativeApi(url, requestOptionsWithBody('POST', ownerHeaders, body))
    expect(authenticated.status).toBe(400)
    expect(authenticated.headers.get('Content-Type')).toBe('application/json')
    await expect(authenticated.json()).resolves.toStrictEqual({
      jsonrpc: '2.0',
      // oxlint-disable-next-line unicorn/no-null -- JSON-RPC requires a null ID when the request could not be parsed.
      id: null,
      error: { code: -32_700, message: 'Parse error' },
    })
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
        { ...ownerHeaders, Accept: 'application/json, text/event-stream' },
        JSON.stringify({ jsonrpc: '2.0', id: 'unknown-method', method: 'foo/bar', params: {} }),
      ),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/json')
    await expect(res.json()).resolves.toStrictEqual({
      jsonrpc: '2.0',
      id: 'unknown-method',
      error: { code: -32_601, message: 'Method not found' },
    })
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

  test('non-object params on tools/call is a JSON-RPC error on HTTP 200', async () => {
    expect.hasAssertions()
    await handleNonObjectParams()
  })

  test('a request without an ID returns a JSON-RPC result without an ID', async () => {
    const { ownerHeaders, workspaceId } = await seedMcpOwner()
    const res = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, {
      method: 'POST',
      headers: ownerHeaders,
      // No "id" field in the request body
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: {} }),
    })
    expect(res.status).toBe(200)
    const body: unknown = await res.json()
    expect(body).toMatchObject({ jsonrpc: '2.0', result: { cacheScope: 'private' } })
    expect(body).not.toHaveProperty('id')
  })
})
