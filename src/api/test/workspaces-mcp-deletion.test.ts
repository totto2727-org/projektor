import { describe, beforeEach, test, expect } from '@effect/vitest'
import { String } from 'effect'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import {
  seedFixture,
  authHeaders,
  seedProject,
  toolError,
  seedWorkspace,
  seedUser,
  seedMember,
  seedToken,
} from './helpers.ts'
import { parseNativeMcpText, OkResponse } from './response-json.ts'
import { initializeWorkspaceMcp, callMcpTool, mcpCall } from './workspaces-test-fixture.ts'
import type { WorkspaceMcpTestContext } from './workspaces-test-fixture.ts'

describe('workspaces MCP', () => {
  beforeEach<WorkspaceMcpTestContext>(initializeWorkspaceMcp)

  test('delete_workspace removes the workspace and returns ok: true', async () => {
    const extra = await seedFixture({ role: 'owner' })
    const extraHeaders = authHeaders(extra.token, extra.workspace.slug)

    const res = await callMcpTool(
      extra.workspace.id,
      { arguments: { workspaceSlug: extra.workspace.slug }, name: 'delete_workspace' },
      extraHeaders,
    )

    expect('error' in res).toBe(false)

    const data = parseNativeMcpText(res.result.content[0].text, OkResponse)

    expect(data.ok).toBe(true)
  })

  /*
   * The zero-project path above only proves the guard's count reads 0. This covers the
   * other side of it, which nothing else exercised (PROJ-647 rewrote it to use $count).
   */
  test('delete_workspace refuses while the workspace still has projects', async () => {
    const extra = await seedFixture({ role: 'owner' })
    const extraHeaders = authHeaders(extra.token, extra.workspace.slug)
    await seedProject(extra.workspace.id, `P${String.takeLeft(await runTestEffect(fixtureUuid), 6).toUpperCase()}`)

    const res = await mcpCall(
      extra.workspace.id,
      { arguments: { workspaceSlug: extra.workspace.slug }, name: 'delete_workspace' },
      extraHeaders,
    )

    expect(toolError(res)?.code).toBe('conflict')
  })

  test('delete_workspace returns error for non-owner', async () => {
    const ws = await seedWorkspace(`mcp-del-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    const memberUser = await seedUser(`m-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(ws.id, memberUser.id, 'member')
    const memberToken = await seedToken(ws.id, memberUser.id)
    const memberHeaders = authHeaders(memberToken, ws.slug)

    const res = await mcpCall(ws.id, { arguments: { workspaceSlug: ws.slug }, name: 'delete_workspace' }, memberHeaders)

    expect(toolError(res)?.code).toBe('forbidden')
  })

  test('delete_workspace returns error when workspace has projects', async () => {
    const extra = await seedFixture({ role: 'owner' })
    await seedProject(extra.workspace.id)
    const extraHeaders = authHeaders(extra.token, extra.workspace.slug)

    const res = await mcpCall(
      extra.workspace.id,
      { arguments: { workspaceSlug: extra.workspace.slug }, name: 'delete_workspace' },
      extraHeaders,
    )

    expect(toolError(res)?.code).toBe('conflict')
    expect(toolError(res)?.message).toBe('Delete all projects before deleting the workspace')
  })
})
