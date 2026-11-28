import { beforeAll, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedFixture, seedProject, seedGroupGrant, toolError } from '#api/test/helpers.ts'

import { raiseCatalogRateLimit, rpc } from './arg-validation-scenario-fixture.ts'

describe('covers PROJ-920: MCP tool arguments are type-checked before the handler runs', () => {
  beforeAll(raiseCatalogRateLimit)

  test('keeps group and project clear values flowing through MCP', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const project = await seedProject(testFixture.workspace.id)
    const { groupId } = await seedGroupGrant(testFixture.workspace.id, testFixture.user.id, project.id)

    const setDescription = await rpc(testFixture.workspace.id, headers, {
      name: 'update_group',
      arguments: { description: 'temporary description', id: groupId },
    })
    expect(toolError(setDescription)).toBeUndefined()
    const clearDescription = await rpc(testFixture.workspace.id, headers, {
      name: 'update_group',
      // oxlint-disable-next-line unicorn/no-null -- An explicit update clears the persisted group description.
      arguments: { description: null, id: groupId },
    })
    expect(toolError(clearDescription)).toBeUndefined()
    const group = await env.DB.prepare('SELECT description FROM user_groups WHERE id = ?')
      .bind(groupId)
      .first<{ description: string | null }>()
    expect(group?.description).toBeNull()

    const projectSet = await rpc(testFixture.workspace.id, headers, {
      name: 'update_project',
      arguments: { agentWipLimit: 5, id: project.id },
    })

    const projectClear = await rpc(testFixture.workspace.id, headers, {
      name: 'update_project',
      // oxlint-disable-next-line unicorn/no-null -- An explicit update clears the stored project work-in-progress limit.
      arguments: { agentWipLimit: null, id: project.id },
    })

    const projectRow = await env.DB.prepare('SELECT agent_wip_limit FROM projects WHERE id = ?')
      .bind(project.id)
      .first<{ agent_wip_limit: number | null }>()
    expect([toolError(projectSet), toolError(projectClear)]).toStrictEqual([undefined, undefined])
    expect(projectRow?.agent_wip_limit).toBeNull()
  })

  test('accepts nullable create_issue fields declared by the MCP schema', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const headers = authHeaders(testFixture.token, testFixture.workspace.slug)
    const project = await seedProject(testFixture.workspace.id)
    const res = await rpc(testFixture.workspace.id, headers, {
      name: 'create_issue',
      arguments: {
        projectId: project.id,
        title: 'Nullable create inputs',
        // oxlint-disable-next-line unicorn/no-null -- The create tool declares the supplied status ID nullable.
        statusId: null,
        // oxlint-disable-next-line unicorn/no-null -- The create tool declares the supplied parent ID nullable.
        parentId: null,
        // oxlint-disable-next-line unicorn/no-null -- The create tool declares the supplied type ID nullable.
        typeId: null,
      },
    })
    expect(toolError(res)).toBeUndefined()
  })
})
