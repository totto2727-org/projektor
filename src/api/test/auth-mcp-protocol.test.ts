import { beforeEach, describe, expect, test } from '@effect/vitest'
import { String, Schema } from 'effect'

import { asciiCaseInsensitivePattern } from '#contracts/ascii-case.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, seedFixture, seedUserToken, seedWorkspaceRoles, toolError } from './helpers.ts'
import { fetchNativeApi, fetchNativeMcpTool, nativeMcpRequest } from './native-fetch.ts'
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
    nativeMcpRequest('tools/list', undefined, {
      Authorization: `Bearer ${fixture.token}`,
      'X-Workspace-Slug': missingSlug,
    }),
  )

  expect(res.status).toBe(404)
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

describe('authentication before MCP decoding', () => {
  test('authenticates before parsing malformed JSON and lets Effect report the parse failure', async () => {
    const { ownerHeaders, workspaceId } = await seedMcpOwner()
    const url = `http://localhost/mcp/${workspaceId}`
    const body = '{malformed'

    const unauthenticated = await fetchNativeApi(url, { ...nativeMcpRequest('tools/list'), body })

    expect(unauthenticated.status).toBe(401)
    expect(unauthenticated.headers.get('WWW-Authenticate')).toContain(
      `resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp/${workspaceId}"`,
    )

    const authenticated = await fetchNativeApi(url, {
      ...nativeMcpRequest('tools/list', undefined, ownerHeaders),
      body,
    })

    expect(authenticated.status).toBe(200)

    const errorResponse = Schema.Struct({ error: Schema.Struct({ code: Schema.Number }) })
    const parsed = await readNativeJson(authenticated, errorResponse)

    expect(parsed.error.code).toBe(-32_700)
  })

  test('returns 404 for an unknown workspace before handling the request body', async () => {
    expect.hasAssertions()

    await rejectUnknownWorkspace()
  })
})
