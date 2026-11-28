import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { authHeaders, seedGroupGrant, seedIssue, seedProject, seedWorkspaceRoles } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { parseNativeMcpText, IdListResponse, readNativeJson, readNativeMcpResultText } from '#api/test/response-json.ts'

import { callMcpTool } from './scenario-fixture.ts'

describe('covers PROJ-931 — get_issues project visibility', () => {
  test('a member without a grant gets refs and ids from a hidden project as missing (MCP + REST)', async () => {
    const roles = await seedWorkspaceRoles()
    const granted = await seedProject(roles.workspace.id, 'SEEN')
    await seedGroupGrant(roles.workspace.id, roles.member.user.id, granted.id, 'member')
    const hiddenProject = await seedProject(roles.workspace.id, 'HIDN')
    const visible = await seedIssue(roles.workspace.id, granted.id, roles.owner.user.id, {
      title: 'Visible',
    })
    const hidden = await seedIssue(roles.workspace.id, hiddenProject.id, roles.owner.user.id, {
      title: 'Hidden',
    })
    const hiddenRef = `HIDN-${hidden.number}`
    const visibleRef = `SEEN-${visible.number}`

    const res = await callMcpTool(
      { workspaceId: roles.workspace.id, token: roles.member.token, slug: roles.workspace.slug },
      {
        arguments: { ids: [hidden.id], refs: [hiddenRef, visibleRef] },
        name: 'get_issues',
      },
    )
    expect(res.error).toBeUndefined()
    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({
        items: IdListResponse,
        missing: Schema.Array(Schema.String).pipe(Schema.mutable),
      }),
    )
    expect(data.items.map((item) => item.id)).toStrictEqual([visible.id])
    expect(data.missing).toStrictEqual([hiddenRef, hidden.id])

    const rest = await fetchNativeApi(
      `http://localhost/api/issues/batch?refs=${hiddenRef},${visibleRef}&ids=${hidden.id}`,
      { headers: authHeaders(roles.member.token, roles.workspace.slug) },
    )
    const restDataShape = Schema.Struct({
      items: IdListResponse,
      missing: Schema.Array(Schema.String).pipe(Schema.mutable),
    })
    const restData = await readNativeJson(rest, restDataShape)
    expect(restData.items.map((item) => item.id)).toStrictEqual([visible.id])
    expect(restData.missing).toStrictEqual([hiddenRef, hidden.id])
  })

  test('a ref whose key also exists in another workspace never resolves across workspaces', async () => {
    const mine = await seedWorkspaceRoles()
    const theirs = await seedWorkspaceRoles()
    await seedProject(mine.workspace.id, 'DUPE')
    const theirProject = await seedProject(theirs.workspace.id, 'DUPE')
    const theirIssue = await seedIssue(theirs.workspace.id, theirProject.id, theirs.owner.user.id, {
      title: 'Other tenant',
    })
    const ref = `DUPE-${theirIssue.number}`
    const res = await callMcpTool(
      { workspaceId: mine.workspace.id, token: mine.owner.token, slug: mine.workspace.slug },
      {
        arguments: { ids: [theirIssue.id], refs: [ref] },
        name: 'get_issues',
      },
    )
    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({
        items: Schema.Array(Schema.Unknown).pipe(Schema.mutable),
        missing: Schema.Array(Schema.String).pipe(Schema.mutable),
      }),
    )
    expect(data.items).toStrictEqual([])
    expect(data.missing).toStrictEqual([ref, theirIssue.id])
  })
})
