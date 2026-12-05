import { Iterable, Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { TOOL_COUNT, TOOL_DOMAIN_SLUGS } from '#api/mcp/catalog.ts'

import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi, nativeMcpRequest } from './native-fetch.ts'
import { readNativeJson, RpcTextResponse } from './response-json.ts'

type TestData = Readonly<{
  headers: Record<string, string>
  workspaceId: string
}>

const seedTestData = async function seedTestData(): Promise<TestData> {
  const fixture = await seedFixture()
  const workspaceId = fixture.workspace.id
  const headers = authHeaders(fixture.token, fixture.workspace.slug)
  return { headers, workspaceId }
}

const toolSchema = Schema.Struct({ name: Schema.String })
const toolList = Schema.Struct({ result: Schema.Struct({ tools: Schema.Array(toolSchema) }) })
const mcpFetch = async function mcpFetch(
  { workspaceId, headers }: TestData,
  request: Readonly<{ method: string; params: unknown }>,
  query = '',
): Promise<Response> {
  return fetchNativeApi(
    `http://localhost/mcp/${workspaceId}${query}`,
    nativeMcpRequest(request.method, request.params, headers),
  )
}
const listTools = async function listTools(fixture: TestData, query = ''): Promise<typeof toolList.Type> {
  const response = await mcpFetch(fixture, { method: 'tools/list', params: {} }, query)
  return readNativeJson(response, toolList)
}
describe('covers MCP tools/list domain filtering (PROJ-716)', () => {
  test('no domains param returns the full unfiltered catalog', async () => {
    const fixture = await seedTestData()
    const res = await listTools(fixture)
    expect(res.result.tools).toHaveLength(TOOL_COUNT)
  })

  test("filters to the requested domain's tools only", async () => {
    const fixture = await seedTestData()
    const res = await listTools(fixture, '?domains=issues')
    const names = res.result.tools.map((tool) => tool.name)
    expect(names).toContain('get_issue')
    expect(names).toContain('list_issues')
    expect(names).not.toContain('get_wiki_page')
    expect(names.length).toBeLessThan(TOOL_COUNT)
  })

  test('unions tools across multiple requested domains', async () => {
    const fixture = await seedTestData()
    const res = await listTools(fixture, '?domains=issues,wiki')
    const names = res.result.tools.map((tool) => tool.name)
    expect(names).toContain('get_issue')
    expect(names).toContain('get_wiki_page')
  })

  test('dedupes repeated slugs and ignores order', async () => {
    const fixture = await seedTestData()
    const dupRes = await listTools(fixture, '?domains=issues,issues,issues')
    const straightRes = await listTools(fixture, '?domains=issues')
    expect(dupRes.result.tools.map((tool) => tool.name).toSorted()).toStrictEqual(
      straightRes.result.tools.map((tool) => tool.name).toSorted(),
    )

    const forwardRes = await listTools(fixture, '?domains=issues,wiki')
    const reversedRes = await listTools(fixture, '?domains=wiki,issues')
    expect(forwardRes.result.tools.map((tool) => tool.name).toSorted()).toStrictEqual(
      reversedRes.result.tools.map((tool) => tool.name).toSorted(),
    )
  })

  test('unknown domain slug returns an MCP invalid-params error naming valid domains, never a silent full catalog', async () => {
    expect.hasAssertions()
    const fixture = await seedTestData()
    const res = await mcpFetch(fixture, { method: 'tools/list', params: {} }, '?domains=not-a-domain')
    const errorBody = Schema.Struct({ error: Schema.Struct({ message: Schema.String }) })
    const body = await readNativeJson(res, errorBody)
    expect(body.error.message).toContain('not-a-domain')
    Iterable.forEach(TOOL_DOMAIN_SLUGS, (slug) => {
      expect(body.error.message).toContain(slug)
    })
  })

  test('one unknown slug among valid ones still fails closed', async () => {
    const fixture = await seedTestData()
    const res = await mcpFetch(fixture, { method: 'tools/list', params: {} }, '?domains=issues,bogus-domain')
    const errorBody = Schema.Struct({ error: Schema.Struct({ code: Schema.Number }) })
    const body = await readNativeJson(res, errorBody)
    expect(body.error.code).toBe(-32_602)
  })

  test('blank domains param behaves like no filter', async () => {
    const fixture = await seedTestData()
    const res = await listTools(fixture, '?domains=')
    expect(res.result.tools).toHaveLength(TOOL_COUNT)
  })

  test('tools/call still serves a tool that was filtered out of the listing', async () => {
    const fixture = await seedTestData()
    const listRes = await listTools(fixture, '?domains=issues')
    expect(listRes.result.tools.map((tool) => tool.name)).not.toContain('get_wiki_page')

    const response = await mcpFetch(
      fixture,
      { method: 'tools/call', params: { arguments: { query: '' }, name: 'search_wiki' } },
      '?domains=issues',
    )
    const callRes = await readNativeJson(response, RpcTextResponse)
    expect(callRes.result.content[0].text).toBeDefined()
  })
})
