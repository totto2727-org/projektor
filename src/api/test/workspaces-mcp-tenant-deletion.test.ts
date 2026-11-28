import { Predicate, String } from 'effect'
import { describe, beforeEach, test, expect } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedFixture, authHeaders, seedWorkspace, toolError, seedMember } from './helpers.ts'
import { initializeWorkspaceMcp, mcpCall } from './workspaces-test-fixture.ts'
import type { WorkspaceMcpTestContext } from './workspaces-test-fixture.ts'

const workspaceExists = async function workspaceExists(id: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT id FROM workspaces WHERE id = ?').bind(id).first()
  return Predicate.isNotNullish(row)
}

describe('workspaces MCP', () => {
  beforeEach<WorkspaceMcpTestContext>(initializeWorkspaceMcp)

  describe('covers PROJ-884: delete_workspace cannot cross tenants', () => {
    test("owner of A cannot delete B (not a member of B) via A's MCP URL", async () => {
      const testFixture = await seedFixture({ role: 'owner' })
      const victim = await seedWorkspace(`victim-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)

      const res = await mcpCall(
        testFixture.workspace.id,
        { arguments: { workspaceSlug: victim.slug }, name: 'delete_workspace' },
        authHeaders(testFixture.token, testFixture.workspace.slug),
      )

      expect(toolError(res)?.code).toBe('not_found')
      expect(toolError(res)?.message).toMatch(/not found/iu)
      await expect(workspaceExists(victim.id)).resolves.toBe(true)
      await expect(workspaceExists(testFixture.workspace.id)).resolves.toBe(true)
    })

    test("owner of A and B, using a token confined to A, cannot delete B via A's MCP URL", async () => {
      const testFixture = await seedFixture({ role: 'owner' })
      const workspace = await seedWorkspace(`both-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
      await seedMember(workspace.id, testFixture.user.id, 'owner')

      const res = await mcpCall(
        testFixture.workspace.id,
        { arguments: { workspaceSlug: workspace.slug }, name: 'delete_workspace' },
        authHeaders(testFixture.token, testFixture.workspace.slug),
      )

      expect(toolError(res)?.code).toBe('not_found')
      await expect(workspaceExists(workspace.id)).resolves.toBe(true)
    })
  })
})
