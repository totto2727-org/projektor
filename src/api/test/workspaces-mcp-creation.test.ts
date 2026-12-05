import { Schema } from 'effect'
import { describe, beforeEach, test, expect } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { toolError } from './helpers.ts'
import { parseNativeMcpText, IdResponse } from './response-json.ts'
import { initializeWorkspaceMcp, callMcpTool, mcpCall } from './workspaces-test-fixture.ts'
import type { WorkspaceMcpTestContext } from './workspaces-test-fixture.ts'

describe('workspaces MCP', () => {
  beforeEach<WorkspaceMcpTestContext>(initializeWorkspaceMcp)

  test<WorkspaceMcpTestContext>('create_workspace creates a workspace and returns id, name, slug', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(
      workspaceId,
      { arguments: { name: 'New Workspace', slug: 'new-ws' }, name: 'create_workspace' },
      userHeaders,
    )

    expect('error' in res).toBe(false)
    const created = parseNativeMcpText(
      res.result.content[0].text,
      Schema.Struct({ id: Schema.String, name: Schema.String, slug: Schema.String }),
    )
    expect(isNonEmptyText(created.id)).toBe(true)
    expect(created.name).toBe('New Workspace')
    expect(created.slug).toBe('new-ws')
  })

  test<WorkspaceMcpTestContext>('create_workspace adds caller as owner and seeds defaults', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await callMcpTool(
      workspaceId,
      { arguments: { name: 'Seeded', slug: 'seeded-ws' }, name: 'create_workspace' },
      userHeaders,
    )

    expect('error' in res).toBe(false)
    const created = parseNativeMcpText(res.result.content[0].text, IdResponse)

    // Caller should be able to list it via list_workspaces
    const listRes = await callMcpTool(workspaceId, { arguments: {}, name: 'list_workspaces' }, userHeaders)
    const workspaces = parseNativeMcpText(
      listRes.result.content[0].text,
      Schema.Array(Schema.Struct({ id: Schema.String, role: Schema.String })).pipe(Schema.mutable),
    )
    const newWs = workspaces.find((workspace) => workspace.id === created.id)
    expect(newWs).toBeDefined()
    expect(newWs?.role).toBe('owner')
  })

  test<WorkspaceMcpTestContext>('create_workspace returns conflict error when slug already taken', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    await mcpCall(
      workspaceId,
      { arguments: { name: 'First', slug: 'dup-slug' }, name: 'create_workspace' },
      userHeaders,
    )
    const res = await mcpCall(
      workspaceId,
      { arguments: { name: 'Second', slug: 'dup-slug' }, name: 'create_workspace' },
      userHeaders,
    )
    expect(toolError(res)?.code).toBe('conflict')
    expect(toolError(res)?.message).toBe('Slug already taken')
  })

  test<WorkspaceMcpTestContext>('create_workspace returns error when required fields missing', async ({
    workspaceFixture: { userHeaders, workspaceId },
  }) => {
    const res = await mcpCall(workspaceId, { arguments: { name: 'No Slug' }, name: 'create_workspace' }, userHeaders)
    expect(toolError(res)?.code).toBe('validation')
  })
})
