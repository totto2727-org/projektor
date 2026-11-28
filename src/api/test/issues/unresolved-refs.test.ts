import { describe, expect, test } from 'vite-plus/test'

import { seedGroupGrant, seedIssue, seedProject, seedWorkspaceRoles, toolError } from '#api/test/helpers.ts'
import { ItemsResponse, parseNativeMcpText, readNativeMcpResultText } from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { callMcpTool, seedIssueRefFixture, callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('covers PROJ-713 — write tools resolve refs/keys server-side', () => {
  test('an unresolvable ref returns NotFoundError, not a silent empty result', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id: 'NOPE-1', title: 'x' },
      name: 'update_issue',
    })
    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('not_found')
  })

  test('an unresolvable project key returns NotFoundError, not a silent empty result', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { projectId: 'NOPE', title: 'x' },
      name: 'create_issue',
    })
    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('not_found')
  })

  test('update_issue with a parentId ref to an invisible project fails the same as an unresolvable ref', async () => {
    await seedIssueRefFixture()
    const roles = await seedWorkspaceRoles()
    const writableProject = await seedProject(roles.workspace.id, 'WRIT')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, writableProject.id, 'member')
    const hiddenProject = await seedProject(roles.workspace.id, 'HIDE')

    const mine = await seedIssue(roles.workspace.id, writableProject.id, roles.owner.user.id, {
      title: 'Mine',
    })
    const hidden = await seedIssue(roles.workspace.id, hiddenProject.id, roles.owner.user.id, {
      title: 'Hidden',
    })

    const missingRes = await callMcpTool(
      { workspaceId: roles.workspace.id, token: roles.member.token, slug: roles.workspace.slug },
      {
        arguments: { id: mine.id, parentId: await runTestEffect(fixtureUuid) },
        name: 'update_issue',
      },
    )
    const invisibleRes = await callMcpTool(
      { workspaceId: roles.workspace.id, token: roles.member.token, slug: roles.workspace.slug },
      {
        arguments: { id: mine.id, parentId: hidden.id },
        name: 'update_issue',
      },
    )

    expect(missingRes.error).toBeUndefined()
    expect(invisibleRes.error).toBeUndefined()
    const missingErr = toolError(missingRes)
    const invisibleErr = toolError(invisibleRes)
    expect(missingErr).toBeDefined()
    expect({ code: invisibleErr?.code, message: invisibleErr?.message, hint: invisibleErr?.hint }).toStrictEqual({
      code: missingErr?.code,
      message: missingErr?.message,
      hint: missingErr?.hint,
    })
  })

  test("list_issues with a project key the caller can't see returns an empty page, not a 404, same as a nonexistent key", async () => {
    await seedIssueRefFixture()
    const roles = await seedWorkspaceRoles()
    const hiddenProject = await seedProject(roles.workspace.id, 'HIDE')
    await seedIssue(roles.workspace.id, hiddenProject.id, roles.owner.user.id, {
      title: 'Hidden',
    })

    const nonexistentRes = await callMcpTool(
      { workspaceId: roles.workspace.id, token: roles.member.token, slug: roles.workspace.slug },
      {
        arguments: { projectId: 'NOPE' },
        name: 'list_issues',
      },
    )
    const invisibleRes = await callMcpTool(
      { workspaceId: roles.workspace.id, token: roles.member.token, slug: roles.workspace.slug },
      {
        arguments: { projectId: 'HIDE' },
        name: 'list_issues',
      },
    )

    expect(nonexistentRes.error).toBeUndefined()
    expect(invisibleRes.error).toBeUndefined()
    const nonexistentPage = parseNativeMcpText(readNativeMcpResultText(nonexistentRes.result), ItemsResponse)
    const invisiblePage = parseNativeMcpText(readNativeMcpResultText(invisibleRes.result), ItemsResponse)
    expect(nonexistentPage.items).toStrictEqual([])
    expect(invisiblePage.items).toStrictEqual([])
  })
})
