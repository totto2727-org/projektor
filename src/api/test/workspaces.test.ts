import { Schema, String } from 'effect'
import { describe, beforeEach, test, expect } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedFixture, seedWorkspace, seedMember, seedToken } from './helpers.ts'
import { parseNativeMcpText, IdListResponse } from './response-json.ts'
import { initializeWorkspaceMcp, callMcpTool } from './workspaces-test-fixture.ts'
import type { WorkspaceMcpTestContext } from './workspaces-test-fixture.ts'

describe('workspaces MCP', () => {
  beforeEach<WorkspaceMcpTestContext>(initializeWorkspaceMcp)

  test<WorkspaceMcpTestContext>('list_workspaces returns the single workspace the user belongs to', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Array(Schema.Struct({ id: Schema.String, role: Schema.String })).pipe(Schema.mutable),
    )
    expect(Array.isArray(data)).toBe(true)
    expect(data).toHaveLength(1)
    expect(data[0].id).toBe(workspaceId)
    expect(data[0].role).toBe('owner')
  })

  test<WorkspaceMcpTestContext>('list_workspaces returns both workspaces when user is a member of two', async ({
    workspaceFixture: { userHeaders, userId, workspaceId },
  }) => {
    // Add user to a second workspace
    const ws2 = await seedWorkspace(`ws2-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    await seedMember(ws2.id, userId, 'member')
    await seedToken(ws2.id, userId)

    // Call using either workspace as the path param — should still return both
    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(res.result.content[0].text, IdListResponse)
    expect(data).toHaveLength(2)
    const ids = data.map((workspace) => workspace.id)
    expect(ids).toContain(workspaceId)
    expect(ids).toContain(ws2.id)
  })

  test<WorkspaceMcpTestContext>('list_workspaces does not expose workspaces of other users', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    // Create a second user with their own workspace
    const other = await seedFixture({ role: 'owner' })

    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(res.result.content[0].text, IdListResponse)
    const ids = data.map((workspace) => workspace.id)
    expect(ids).not.toContain(other.workspace.id)
  })

  test<WorkspaceMcpTestContext>('list_workspaces returns workspace id, name, slug, role fields', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)

    expect('error' in res).toBe(false)
    const data = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).pipe(Schema.mutable),
    )
    expect(data[0]).toHaveProperty('id')
    expect(data[0]).toHaveProperty('name')
    expect(data[0]).toHaveProperty('slug')
    expect(data[0]).toHaveProperty('role')
  })
})
