import { assert, describe, expect, it, test } from '@effect/vitest'
import { Effect, Layer, Schema } from 'effect'
import { McpClient, McpProtocol } from 'effect/ai'
import { FetchHttpClient } from 'effect/http'

import { authHeaders, seedIssueFixture } from './helpers.ts'
import { fetchNativeApi, nativeMcpRequest } from './native-fetch.ts'
import { McpRpcResponse, readNativeJson } from './response-json.ts'

const nativeFetch: typeof globalThis.fetch = async (input, init) => fetchNativeApi(new Request(input, init))

describe('official Effect MCP transport', () => {
  test.each([
    { label: 'malformed JSON', body: '{bad json', status: 200, code: -32_700 },
    { label: 'a request batch', body: '[{"id":1,"jsonrpc":"2.0","method":"tools/list"}]', status: 400, code: -32_600 },
  ])('rejects $label with the stateless protocol error', async ({ body, status, code }) => {
    const { token, slug, workspaceId } = await seedIssueFixture({ role: 'owner' })
    const request = nativeMcpRequest('tools/list', undefined, authHeaders(token, slug))
    const response = await fetchNativeApi(`http://localhost/mcp/${workspaceId}`, { ...request, body })

    expect(response.status).toBe(status)

    const result = await readNativeJson(response, McpRpcResponse)

    expect(result.error?.code).toBe(code)
    expect(result.result).toBeUndefined()
  })

  it.live('the official client discovers capabilities and calls a workspace tool through the Worker', () =>
    Effect.gen(function* () {
      expect.hasAssertions()

      const fixture = yield* Effect.promise(async () =>
        seedIssueFixture({ role: 'owner', issueTitle: 'Official MCP client smoke test' }),
      )
      const clientLayer = McpClient.layerHttp({
        name: 'projektor-acceptance',
        version: '1.0',
        protocol: McpProtocol.v2026_07_28,
        url: `http://localhost/mcp/${fixture.workspaceId}`,
        headers: authHeaders(fixture.token, fixture.slug),
      })
      // oxlint-disable-next-line rules/no-effect-provide -- This integration fixture runs the real MCP client on the Web Fetch transport.
      const nativeClient = clientLayer.pipe(Layer.provide(FetchHttpClient.layer))
      const checkClient = Effect.gen(function* () {
        const client = yield* McpClient.McpClient
        const catalog = yield* client.listToolsWithCacheHint()
        const tool = catalog.tools.find(({ name }) => name === 'get_issue')
        assert.isDefined(tool)
        const result = yield* client.callTool({ tool, arguments: { id: fixture.issueId } })
        const prompts = yield* client.listPrompts()

        expect(client.protocolVersion).toBe('2026-07-28')
        expect(client.serverInfo?.name).toBe('projektor')
        expect(catalog.cacheHint?.cacheScope).toBe('private')

        const [content] = result.content
        assert(content.type === 'text')

        expect(content.text).toContain(fixture.issueId)
        expect(prompts.map(({ name }) => name)).toContain('epic-goal')
      })
      return yield* checkClient.pipe(
        // oxlint-disable-next-line rules/no-effect-provide -- Build and dispose the real MCP client in this test's scope.
        Effect.provide(nativeClient),
        // oxlint-disable-next-line rules/no-effect-provide -- The native test binding covers the client's initial handshake and later requests.
        Effect.provideService(FetchHttpClient.Fetch, nativeFetch),
      )
    }),
  )

  test('rejects a mismatched routing header before invoking the named tool', async () => {
    const fixture = await seedIssueFixture({ role: 'owner' })
    const request = nativeMcpRequest(
      'tools/call',
      { name: 'get_issue', arguments: { id: fixture.issueId } },
      authHeaders(fixture.token, fixture.slug),
    )
    const headers = new Headers(request.headers)
    headers.set('Mcp-Name', 'list_issues')
    const response = await fetchNativeApi(`http://localhost/mcp/${fixture.workspaceId}`, { ...request, headers })

    expect(response.status).toBe(400)

    const error = Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })
    const body = await readNativeJson(response, error)

    expect(body.error.message).toContain('Mcp-Name')
  })
})
