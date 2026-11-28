import { BrowserCrypto } from '@effect/platform-browser'
/*
 * PROJ-893: a failed tools/call is a tool *result* (`isError: true`) with a code and a
 * next-step hint, so the model can self-correct. JSON-RPC errors are reserved for protocol
 * faults; scope denials stay an HTTP 403 with a WWW-Authenticate challenge (PROJ-651).
 */
import { Crypto, Effect, Predicate } from 'effect'
import { afterAll, assert, beforeAll, beforeEach, describe, expect, test } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedIssueFixture, seedProjectFixture, seedToken, toolError } from './helpers.ts'
import type { ToolErrorBody } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { IdListResponse, McpRpcResponse, SlugResponse, parseNativeMcpText, readNativeJson } from './response-json.ts'

const fixtureUuid = Crypto.Crypto.use((service) => service.randomUUIDv4()).pipe(Effect.provide(BrowserCrypto.layer))

const firstContentText = (reply: typeof McpRpcResponse.Type): string => {
  const text = reply.result?.content?.[0]?.text
  assert(Predicate.isString(text), 'expected MCP tool content')
  return text
}

interface ToolErrorFixture {
  fixture: Awaited<ReturnType<typeof seedIssueFixture>>
}

// This suite makes more calls per token than vite.config.ts's RATE_LIMIT_API_MAX.
const prevApiMax = env.RATE_LIMIT_API_MAX
const raiseApiLimit = (): void => {
  env.RATE_LIMIT_API_MAX = '1000'
}
const restoreApiLimit = (): void => {
  env.RATE_LIMIT_API_MAX = prevApiMax
}
const seedToolScenario = async (scenario: ToolErrorFixture): Promise<void> => {
  const fixture = await seedIssueFixture({ role: 'owner' })
  scenario.fixture = fixture
}

const post = async function post(
  scenario: ToolErrorFixture,
  body: unknown,
  token = scenario.fixture.token,
): Promise<Response> {
  return fetchNativeApi(
    `http://localhost/mcp/${scenario.fixture.workspaceId}`,
    requestOptionsWithBody(
      'POST',
      { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      Predicate.isString(body) ? body : JSON.stringify(body),
    ),
  )
}

const call = async function call(
  scenario: ToolErrorFixture,
  name: string,
  args: unknown,
): Promise<typeof McpRpcResponse.Type> {
  const res = await post(scenario, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  expect(res.status).toBe(200)
  return readNativeJson(res, McpRpcResponse)
}

/**
 * Asserts the failure is a tool result (not a JSON-RPC error) and returns its body.
 *
 * @param {string} name The name of the MCP tool to call.
 * @param {unknown} args The arguments to send to the tool.
 * @param {ToolErrorFixture} scenario The seeded workspace and token used for the request.
 * @returns {Promise<ToolErrorBody>} The structured tool error body after the response assertions pass.
 */
const failure = async function failure(
  scenario: ToolErrorFixture,
  name: string,
  args: unknown,
): Promise<ToolErrorBody> {
  const res = await call(scenario, name, args)
  expect(res.error, 'must not be a JSON-RPC error').toBeUndefined()
  expect(res.result?.isError).toBe(true)
  const body = toolError(res)
  assert.isDefined(body)
  return body
}

describe('covers PROJ-893: MCP tool failures are isError results', () => {
  beforeAll(raiseApiLimit)
  beforeEach<ToolErrorFixture>(seedToolScenario)

  afterAll(restoreApiLimit)

  test<ToolErrorFixture>('not_found on an issue ref: code, message, and a hint naming the ref format and search_issues', async (scenario) => {
    const toolFailure = await failure(scenario, 'get_issue', { ref: 'PROJ-99999' })
    expect(toolFailure.code).toBe('not_found')
    expect(toolFailure.message).toMatch(/not found/iu)
    expect(toolFailure.hint).toContain('PROJ-42')
    expect(toolFailure.hint).toContain('search_issues')
  })

  test<ToolErrorFixture>('not_found on a wiki slug: the hint points at search_wiki', async (scenario) => {
    const toolFailure = await failure(scenario, 'get_wiki_page', { slug: 'no-such-page' })
    expect(toolFailure.code).toBe('not_found')
    expect(toolFailure.hint).toContain('search_wiki')
  })

  test<ToolErrorFixture>('not_found on an unknown agent session hints at register_agent, not at issue refs', async (scenario) => {
    const toolFailure = await failure(scenario, 'heartbeat_agent', { id: await runTestEffect(fixtureUuid) })
    expect(toolFailure.code).toBe('not_found')
    expect(toolFailure.hint).toContain('register_agent')
  })

  test<ToolErrorFixture>('validation: the offending fields are named in `fields` and in the hint', async (scenario) => {
    const toolFailure = await failure(scenario, 'create_wiki_page', { title: '', content: 'x' })
    expect(toolFailure.code).toBe('validation')
    expect(toolFailure.fields).toHaveProperty('title')
    expect(toolFailure.hint).toContain('title')
  })

  test<ToolErrorFixture>('validation: a missing required argument is named', async (scenario) => {
    const toolFailure = await failure(scenario, 'get_project', {})
    expect(toolFailure.code).toBe('validation')
    expect(toolFailure.message).toMatch(/Missing required argument/u)
    expect(toolFailure.fields).toBeDefined()
    expect(toolFailure.hint).toMatch(/^Fix /u)
  })

  test<ToolErrorFixture>('validation: a wrongly-typed argument is caught before the handler runs', async (scenario) => {
    const toolFailure = await failure(scenario, 'get_issue', { ref: 42 })
    expect(toolFailure.code).toBe('validation')
    expect(toolFailure.fields).toHaveProperty('ref')
  })

  test('forbidden: the hint says what role is needed', async () => {
    const viewer = await seedProjectFixture({ role: 'viewer' })
    const res = await fetchNativeApi(
      `http://localhost/mcp/${viewer.workspaceId}`,
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${viewer.token}`, 'Content-Type': 'application/json' },
        JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: { name: 'Nope', key: 'NOPE' }, name: 'create_project' },
        }),
      ),
    )
    const body = await readNativeJson(res, McpRpcResponse)
    expect(body.error).toBeUndefined()
    const problem = toolError(body)
    expect(problem?.code).toBe('forbidden')
    expect(problem?.hint).toContain('viewer')
  })

  test<ToolErrorFixture>('conflict on a stale wiki save: re-read, then patch_wiki_page — and the current revision is in details', async (scenario) => {
    const created = parseNativeMcpText(
      firstContentText(await call(scenario, 'create_wiki_page', { title: 'Locked Doc', content: 'v1' })),
      SlugResponse,
    )
    await call(scenario, 'update_wiki_page', { slug: created.slug, content: 'v2' })
    const revisions = parseNativeMcpText(
      firstContentText(await call(scenario, 'list_wiki_revisions', { slug: created.slug })),
      IdListResponse,
    )
    const stale = revisions[0].id
    await call(scenario, 'update_wiki_page', { slug: created.slug, content: 'v3', baseRevisionId: stale })

    const toolFailure = await failure(scenario, 'update_wiki_page', {
      slug: created.slug,
      content: 'v4',
      baseRevisionId: stale,
    })
    expect(toolFailure.code).toBe('conflict')
    expect(toolFailure.hint).toContain('get_wiki_page')
    expect(toolFailure.hint).toContain('patch_wiki_page')
    expect(toolFailure.details?.currentRevisionId).toBeTypeOf('string')
  })

  test<ToolErrorFixture>('a successful call is not flagged', async (scenario) => {
    const res = await call(scenario, 'get_issue', { ref: `PROJ-1` })
    expect(res.error).toBeUndefined()
    expect(res.result?.isError).toBeUndefined()
  })
})

describe('individual MCP transport error boundaries', () => {
  beforeAll(raiseApiLimit)
  beforeEach<ToolErrorFixture>(seedToolScenario)

  afterAll(restoreApiLimit)

  describe('covers JSON-RPC errors stay reserved for protocol faults', () => {
    test<ToolErrorFixture>('an unknown tool is a -32601 protocol error, not an isError result', async (scenario) => {
      const res = await call(scenario, 'no_such_tool', {})
      expect(res.error?.code).toBe(-32_601)
      expect(res.result).toBeUndefined()
    })

    test<ToolErrorFixture>('an unknown method is -32601', async (scenario) => {
      const resResponse = await post(scenario, { jsonrpc: '2.0', id: 1, method: 'nope/nope' })
      const res = await readNativeJson(resResponse, McpRpcResponse)
      expect(res.error?.code).toBe(-32_601)
    })

    test<ToolErrorFixture>('malformed JSON is a -32700 parse error', async (scenario) => {
      const res = await post(scenario, '{ not json')
      expect(res.status).toBe(400)
      const body = await readNativeJson(res, McpRpcResponse)
      expect(body.error?.code).toBe(-32_700)
    })

    test<ToolErrorFixture>('a body that is not a request object is a -32600 invalid request', async (scenario) => {
      const res = await post(scenario, [1, 2, 3])
      expect(res.status).toBe(400)
      const body = await readNativeJson(res, McpRpcResponse)
      expect(body.error?.code).toBe(-32_600)
    })

    test<ToolErrorFixture>('a tools/call with no tool name is a -32602 invalid-params protocol error', async (scenario) => {
      const resResponse = await post(scenario, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} })
      const res = await readNativeJson(resResponse, McpRpcResponse)
      expect(res.error?.code).toBe(-32_602)
    })
  })

  test<ToolErrorFixture>('a scope denial stays an HTTP 403 with a WWW-Authenticate challenge', async (scenario) => {
    const readOnly = await seedToken(scenario.fixture.workspaceId, scenario.fixture.userId, { scopes: ['read'] })
    const res = await post(
      scenario,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'create_issue', arguments: { projectId: scenario.fixture.projectId, title: 'x' } },
      },
      readOnly,
    )
    expect(res.status).toBe(403)
    expect(isNonEmptyText(res.headers.get('WWW-Authenticate'))).toBe(true)
    const body = await readNativeJson(res, McpRpcResponse)
    expect(body.error?.code).toBe(-32_003)
    expect(body.result).toBeUndefined()
  })
})
