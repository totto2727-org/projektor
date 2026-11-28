import { Schema, Iterable } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedTaskType } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import {
  JsonRecordResponse,
  TitleItemsResponse,
  parseNativeMcpText,
  IdResponse,
  readNativeJson,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'
import { ListIssuesSchema } from '#contracts/inputs/issues.ts'

import { seedOwnerMcpFixture } from './scenario-fixture.ts'

describe('issues MCP — typeId', () => {
  test('covers MCP list_issues typeId filter returns only matching issues', async () => {
    const { mcpCall, projectId, workspaceId } = await seedOwnerMcpFixture()
    const { id: bugTypeId } = await seedTaskType(workspaceId, { key: 'bug', name: 'Bug' })
    const { id: storyTypeId } = await seedTaskType(workspaceId, { key: 'story', name: 'Story' })

    await mcpCall({
      arguments: { projectId, title: 'Bug issue', typeId: bugTypeId },
      name: 'create_issue',
    })
    await mcpCall({
      arguments: { projectId, title: 'Story issue', typeId: storyTypeId },
      name: 'create_issue',
    })
    await mcpCall({ arguments: { projectId, title: 'Untyped issue' }, name: 'create_issue' })

    const listResp = await mcpCall({ arguments: { typeId: bugTypeId }, name: 'list_issues' })
    expect(listResp.error).toBeUndefined()
    const page = parseNativeMcpText(readNativeMcpResultText(listResp.result), TitleItemsResponse)
    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Bug issue')
  })
})

describe('issues MCP — list_issues filter parity (PROJ-243)', () => {
  test('advertises all ListIssuesSchema optional filter keys in its inputSchema', async () => {
    expect.hasAssertions()
    const { slug, token, workspaceId } = await seedOwnerMcpFixture()
    const res = await fetchNativeApi(
      `http://localhost/mcp/${workspaceId}`,
      requestOptionsWithBody(
        'POST',
        { ...authHeaders(token, slug), 'Content-Type': 'application/json' },
        JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list' }),
      ),
    )
    const inputSchema = Schema.Struct({ properties: JsonRecordResponse })
    const catalogTool = Schema.Struct({ name: Schema.String, inputSchema })
    const result = Schema.Struct({ tools: Schema.Array(catalogTool) })
    const bodyShape = Schema.Struct({ result })
    const body = await readNativeJson(res, bodyShape)
    const listIssuesTool = body.result.tools.find((tool) => tool.name === 'list_issues')
    assert.isDefined(listIssuesTool)
    const advertised = Object.keys(listIssuesTool.inputSchema.properties)
    Iterable.forEach(Object.keys(ListIssuesSchema.shape), (key) => {
      expect(advertised).toContain(key)
    })
  })

  test('respects the noParent filter', async () => {
    const { mcpCall, projectId } = await seedOwnerMcpFixture()
    const parentResp = await mcpCall({
      arguments: { projectId, title: 'Parent issue' },
      name: 'create_issue',
    })
    const { id: parentId } = parseNativeMcpText(readNativeMcpResultText(parentResp.result), IdResponse)
    await mcpCall({
      arguments: { parentId, projectId, title: 'Child issue' },
      name: 'create_issue',
    })

    const listResp = await mcpCall({ arguments: { noParent: true }, name: 'list_issues' })
    expect(listResp.error).toBeUndefined()
    const page = parseNativeMcpText(readNativeMcpResultText(listResp.result), TitleItemsResponse)
    expect(page.items).toHaveLength(1)
    expect(page.items[0].title).toBe('Parent issue')
  })
})
