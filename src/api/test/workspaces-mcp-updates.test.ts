import { describe, beforeEach, test, expect } from '@effect/vitest'
import { Schema, String } from 'effect'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, seedWorkspace, seedUser, seedMember, seedToken, toolError } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { parseNativeMcpText, OkResponse, readNativeJson } from './response-json.ts'
import { initializeWorkspaceMcp, callMcpTool, mcpCall } from './workspaces-test-fixture.ts'
import type { WorkspaceMcpTestContext } from './workspaces-test-fixture.ts'

describe('workspaces MCP', () => {
  beforeEach<WorkspaceMcpTestContext>(initializeWorkspaceMcp)

  test<WorkspaceMcpTestContext>('update_workspace renames the workspace (PROJ-246)', async ({
    workspaceFixture: { slug, userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(
      workspaceId,
      { arguments: { name: 'Renamed via MCP' }, name: 'update_workspace' },
      userHeaders,
    )

    expect('error' in res).toBe(false)

    const data = parseNativeMcpText(res.result.content[0].text, OkResponse)

    expect(data.ok).toBe(true)

    const getRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}`, {
      headers: userHeaders,
    })
    const workspace = await readNativeJson(getRes, Schema.Struct({ name: Schema.String }))

    expect(workspace.name).toBe('Renamed via MCP')
  })

  test('update_workspace returns error for member role (PROJ-246)', async () => {
    const ws = await seedWorkspace(`mcp-update-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    const memberUser = await seedUser(`m-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(ws.id, memberUser.id, 'member')
    const memberToken = await seedToken(ws.id, memberUser.id)
    const memberHeaders = authHeaders(memberToken, ws.slug)

    const res = await mcpCall(ws.id, { arguments: { name: 'Should Fail' }, name: 'update_workspace' }, memberHeaders)

    expect(toolError(res)?.code).toBe('forbidden')
  })

  test<WorkspaceMcpTestContext>('update_workspace returns error when name missing (PROJ-246)', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    // oxlint-disable-next-line rules/no-empty-object -- This case sends an explicit empty tool argument object to check patch validation.
    const res = await mcpCall(workspaceId, { arguments: {}, name: 'update_workspace' }, userHeaders)

    expect(toolError(res)?.code).toBe('validation')
  })
})
