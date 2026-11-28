import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { seedTestData, mcpFetch, listResult } from './mcp/endpoint-fixture.ts'
import { JsonRecordResponse, readNativeJson } from './response-json.ts'

const cacheResult = Schema.Struct({ result: Schema.Struct({ ttlMs: Schema.Number, cacheScope: Schema.String }) })

describe('covers MCP endpoint', () => {
  test('initialize returns server info', async () => {
    const { headers, workspaceId } = await seedTestData()
    const response = await mcpFetch({ workspaceId, headers }, { method: 'initialize', params: {} })
    const serverInfo = Schema.Struct({ name: Schema.String, version: Schema.String })
    const initializeResult = Schema.Struct({ protocolVersion: Schema.String, serverInfo, instructions: Schema.String })
    const res = await readNativeJson(response, Schema.Struct({ result: initializeResult }))
    /*
     * "2025-11-25" is the latest *legacy* protocol version (initialize handshake).
     * "2026-07-28" denotes the modern per-request `_meta` era, which has no
     * initialize method — claiming it here while still running the legacy
     * handshake would misrepresent what this server actually implements.
     */
    expect(res.result.protocolVersion).toBe('2025-11-25')

    /*
     * __PROJEKTOR_VERSION__ is only injected by the release build (scripts/build-release.sh);
     * tests run without that define, so the fallback applies.
     */
    expect(res.result.serverInfo).toMatchObject({ name: 'projektor', version: 'dev' })
    // Instructions point at the canonical workflow spec rather than restating rules (PROJ-251).
    expect(res.result.instructions).toContain('get_workflow')
    // PROJ-599: instructions point working-an-epic agents at the shipped playbook.
    expect(res.result.instructions).toContain('get_playbook("epic-goal")')
    // PROJ-600: capabilities advertise the native prompts primitive.
    expect(res.result).toHaveProperty('capabilities.prompts')
  })

  test('initialize response carries no session identifier (PROJ-452)', async () => {
    const { headers, workspaceId } = await seedTestData()
    const res = await mcpFetch({ workspaceId, headers }, { method: 'initialize', params: {} })
    expect(res.headers.get('Mcp-Session-Id')).toBeNull()
    const body = await readNativeJson(res, Schema.Struct({ result: JsonRecordResponse }))
    expect(body.result).not.toHaveProperty('sessionId')
  })

  test('calls tools/list directly with no prior initialize and no session header (PROJ-452)', async () => {
    const { headers, workspaceId } = await seedTestData()
    /*
     * The 2026-07-28 spec drops the initialize/initialized handshake and
     * Mcp-Session-Id requirement; this asserts projektor never depended on
     * either in the first place — a fresh request with no session state
     * attached succeeds identically to one preceded by `initialize`.
     */
    const resResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: {} })
    const res = await readNativeJson(resResponse, listResult)
    expect(res.result.tools.length).toBeGreaterThan(0)
  })

  test('tools/list includes cache hints (PROJ-454)', async () => {
    const { headers, workspaceId } = await seedTestData()
    const resResponse = await mcpFetch({ workspaceId, headers }, { method: 'tools/list', params: {} })
    const res = await readNativeJson(resResponse, cacheResult)
    expect(res.result.ttlMs).toBeGreaterThan(0)
    expect(res.result.cacheScope).toBe('private')
  })
})
