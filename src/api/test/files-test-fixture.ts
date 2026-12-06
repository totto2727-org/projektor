import { assert, expect } from '@effect/vitest'
import type { Schema } from 'effect'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedFixture } from './helpers.ts'
import type { JsonRpcResult, JsonRpcError } from './helpers.ts'
import type { McpToolRequest } from './native-fetch.ts'
import { fetchNativeMcpTool } from './native-fetch.ts'
import { parseNativeMcpText } from './response-json.ts'

const singleTextResult = 1

export const ENTITY_ID = await runTestEffect(fixtureUuid)

export const mcpCall = async function mcpCall(
  workspaceId: string,
  request: McpToolRequest,
  headers: Record<string, string>,
): Promise<JsonRpcResult<{ content: { text: string }[]; isError?: boolean }> | JsonRpcError> {
  const response = await fetchNativeMcpTool(workspaceId, request, headers)
  return response.json()
}

export const mcpToolResult = async function mcpToolResult<S extends Schema.Constraint>(
  { workspaceId, headers }: { workspaceId: string; headers: Record<string, string> },
  request: McpToolRequest,
  shape: S,
): Promise<S['Type']> {
  const res = await mcpCall(workspaceId, request, headers)
  if ('error' in res) {
    assert.fail(`${request.name} failed: ${JSON.stringify(res.error)}`)
  }
  expect(res.result.isError, `${request.name}: ${JSON.stringify(res.result.content)}`).not.toBe(true)
  expect(res.result.content).toHaveLength(singleTextResult)
  return parseNativeMcpText(res.result.content[0].text, shape)
}

export const seedFilesApiFixture = async function seedFilesApiFixture(): Promise<{
  slug: string
  token: string
  userId: string
  workspaceId: string
}> {
  const { token, workspace, user } = await seedFixture()
  return { slug: workspace.slug, token, userId: user.id, workspaceId: workspace.id }
}
