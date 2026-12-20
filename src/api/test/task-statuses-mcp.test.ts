import { beforeEach, describe, expect, test } from '@effect/vitest'

import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi, nativeMcpRequest } from './native-fetch.ts'
import {
  IdResponse,
  JsonListResponse,
  KeyListResponse,
  OkResponse,
  parseNativeMcpText,
  readNativeMcpResultText,
} from './response-json.ts'

interface McpParityCredentials {
  slug: string
  token: string
  workspaceId: string
}

interface McpParityTestContext {
  requestAuth: McpParityCredentials
}

const mcpCall = async function mcpCall(
  { slug, token, workspaceId }: McpParityCredentials,
  method: string,
  params: unknown,
): Promise<{ result?: { content: { text: string }[] }; error?: { message: string } }> {
  const res = await fetchNativeApi(
    `http://localhost/mcp/${workspaceId}`,
    nativeMcpRequest(method, params, { ...authHeaders(token, slug), 'Content-Type': 'application/json' }),
  )
  return res.json()
}

describe('task Statuses — MCP parity', () => {
  beforeEach<McpParityTestContext>(async (context) => {
    const { token, workspace } = await seedFixture({ role: 'owner' })
    context.requestAuth = { slug: workspace.slug, token, workspaceId: workspace.id }
  })

  test<McpParityTestContext>('list_task_statuses returns empty list', async ({ requestAuth }) => {
    const resp = await mcpCall(requestAuth, 'tools/call', { name: 'list_task_statuses' })

    expect(resp.error).toBeUndefined()

    const data = parseNativeMcpText(readNativeMcpResultText(resp.result), JsonListResponse)

    expect(Array.isArray(data)).toBe(true)
    expect(data).toHaveLength(0)
  })

  test<McpParityTestContext>('create_task_status then list returns the status', async ({ requestAuth }) => {
    await mcpCall(requestAuth, 'tools/call', {
      arguments: { key: 'done', name: 'Done', category: 'done', position: 1 },
      name: 'create_task_status',
    })
    const resp = await mcpCall(requestAuth, 'tools/call', { name: 'list_task_statuses' })
    const data = parseNativeMcpText(readNativeMcpResultText(resp.result), KeyListResponse)

    expect(data).toHaveLength(1)
    expect(data[0].key).toBe('done')
  })

  test<McpParityTestContext>('delete_task_status via MCP returns ok', async ({ requestAuth }) => {
    const createResp = await mcpCall(requestAuth, 'tools/call', {
      arguments: { key: 'tmp', name: 'Tmp', category: 'cancelled' },
      name: 'create_task_status',
    })
    const created = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const deleteResp = await mcpCall(requestAuth, 'tools/call', {
      name: 'delete_task_status',
      arguments: { id: created.id },
    })
    const deleted = parseNativeMcpText(readNativeMcpResultText(deleteResp.result), OkResponse)

    expect(deleted.ok).toBe(true)
  })
})
