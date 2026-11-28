import { Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { toolError } from '#api/test/helpers.ts'
import { readNativeJson } from '#api/test/response-json.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedTestData, mcpFetch, mcpCall } from './endpoint-fixture.ts'

const protocolError = Schema.Struct({ error: Schema.Struct({ code: Schema.Number, message: Schema.String }) })

describe('covers MCP endpoint', () => {
  test('returns JSON-RPC error for unknown method', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await readNativeJson(
      await mcpFetch({ workspaceId, headers }, { method: 'not/a/method', params: {} }),
      protocolError,
    )
    expect(res.error.code).toBe(-32_601)
  })

  test('returns JSON-RPC error for unknown tool', async () => {
    const { headers, workspaceId } = await seedTestData()
    const response = await mcpFetch(
      { workspaceId, headers },
      { method: 'tools/call', params: { arguments: {}, name: 'does_not_exist' } },
    )
    const res = await readNativeJson(response, protocolError)
    expect(res.error.code).toBe(-32_601)
    expect(res.error.message).toContain('does_not_exist')
  })

  // PROJ-893: a ValidationError's per-field messages travel in the tool error's
  // `fields` member of a successful JSON-RPC response.
  test('tools/call ValidationError carries Zod issues in the tool error fields', async () => {
    const { headers, projectId, workspaceId } = await seedTestData()
    const res = await mcpCall(workspaceId, { name: 'create_issue', arguments: { projectId, title: 123 } }, headers)
    const err = toolError(res)
    expect(err?.code).toBe('validation')
    expect(isNonEmptyText(err?.message)).toBe(true)
    expect(globalThis.Array.isArray(err?.fields?.title)).toBe(true)
    expect(err?.hint).toContain('title')
  })

  /*
   * A ServiceError with no structured `details` (e.g. a plain not-found)
   * still omits `details` entirely rather than sending it as null.
   */
  test('tools/call error without structured details omits details', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await mcpCall(
      workspaceId,
      { name: 'get_issue', arguments: { id: await runTestEffect(fixtureUuid) } },
      headers,
    )
    const err = toolError(res)
    expect(err?.code).toBe('not_found')
    assert(err, 'Expected a tool error')
    expect('details' in err).toBe(false)
  })
})
