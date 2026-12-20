import { describe, test, expect } from '@effect/vitest'

import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED, HTTP_FORBIDDEN, HTTP_OK } from '#contracts/http-status.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedGroupGrant,
  seedMember,
  seedProject,
  seedToken,
  seedUser,
  seedWorkspaceRoles,
} from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { IdAndSlugResponse, readNativeJson, SlugResponse } from './response-json.ts'

const pageContent = 'Original deletion target content'

const createDeletionTarget = async (
  headers: Record<string, string>,
  title: string,
  projectId?: string,
): Promise<typeof IdAndSlugResponse.Type> => {
  const res = await fetchNativeApi(
    'http://localhost/api/wiki',
    requestOptionsWithBody('POST', headers, JSON.stringify({ content: pageContent, title, projectId })),
  )

  expect(res.status).toBe(HTTP_CREATED)

  const { id, slug } = await readNativeJson(res, IdAndSlugResponse)
  return { id, slug }
}

const expectWikiDeletion = async ({
  actorHeaders,
  page,
  status,
}: Readonly<{
  actorHeaders: Record<string, string>
  page: typeof IdAndSlugResponse.Type
  status: typeof HTTP_OK | typeof HTTP_FORBIDDEN
}>): Promise<void> => {
  const url = `http://localhost/api/wiki/${page.slug}`
  const deleted = await fetchNativeApi(url, { headers: actorHeaders, method: 'DELETE' })

  expect(deleted.status).toBe(status)

  const stored = await env.DB.prepare('SELECT id, slug, content, deleted_at FROM wiki_pages WHERE id = ?')
    .bind(page.id)
    .first()

  expect(stored).toMatchObject({ ...page, content: pageContent })

  if (status === HTTP_OK) {
    await expect(readNativeJson(deleted, ApiResults.apiDeleteWikiPage)).resolves.toMatchObject({
      ok: true,
      deletedCount: 1,
    })
    expect(stored?.deleted_at).toBeTypeOf('number')
  } else {
    expect(stored?.deleted_at).toBeNull()
  }
}

describe('wiki role guards', () => {
  test('viewer cannot create a wiki page (403)', async () => {
    const roles = await seedWorkspaceRoles()

    const res = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ content: 'test', title: 'Viewer Page' }),
      ),
    )

    expect(res.status).toBe(403)
  })

  test('viewer cannot update a wiki page (403)', async () => {
    const roles = await seedWorkspaceRoles()

    const createRes = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ content: 'original', title: 'Member Page' }),
      ),
    )
    const { slug: pageSlug } = await readNativeJson(createRes, SlugResponse)

    const updateRes = await fetchNativeApi(
      `http://localhost/api/wiki/${pageSlug}`,
      requestOptionsWithBody(
        'PUT',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({ content: 'hacked' }),
      ),
    )

    expect(updateRes.status).toBe(403)
  })

  test.for([
    { role: 'owner', status: HTTP_OK },
    { role: 'admin', status: HTTP_OK },
    { role: 'member', status: HTTP_FORBIDDEN },
    { role: 'viewer', status: HTTP_FORBIDDEN },
  ] as const)('workspace $role gets $status when deleting a workspace page', async ({ role, status }) => {
    expect.hasAssertions()

    const roles = await seedWorkspaceRoles()
    const { id, slug } = roles.workspace
    const admin = await seedUser(`admin-${slug}@example.com`)
    await seedMember(id, admin.id, 'admin')
    const actors = { ...roles, admin: { token: await seedToken(id, admin.id) } }
    const page = await createDeletionTarget(authHeaders(roles.member.token, slug), 'Workspace Deletion Target')
    await expectWikiDeletion({ actorHeaders: authHeaders(actors[role].token, slug), page, status })
  })
})

describe('wiki deletion with a project-admin grant', () => {
  test('a workspace member can delete project pages only until the grant is revoked', async () => {
    const roles = await seedWorkspaceRoles()
    const { id, slug } = roles.workspace
    const ownerHeaders = authHeaders(roles.owner.token, slug)
    const actorHeaders = authHeaders(roles.member.token, slug)
    const project = await seedProject(id)
    const { groupId } = await seedGroupGrant(id, roles.member.user.id, project.id, 'admin')

    const firstPage = await createDeletionTarget(ownerHeaders, 'First Project Page', project.id)
    await expectWikiDeletion({ actorHeaders, page: firstPage, status: HTTP_OK })

    const secondPage = await createDeletionTarget(ownerHeaders, 'Second Project Page', project.id)
    const before = await fetchNativeApi(`http://localhost/api/wiki/${secondPage.slug}`, { headers: actorHeaders })

    expect(before.status).toBe(HTTP_OK)
    await expect(readNativeJson(before, ApiResults.apiGetWikiPage)).resolves.toMatchObject({
      id: secondPage.id,
      project_id: project.id,
    })

    const revoked = await fetchNativeApi(
      `http://localhost/api/workspaces/${slug}/groups/${groupId}/grants/${project.id}`,
      { headers: ownerHeaders, method: 'DELETE' },
    )

    expect(revoked.status).toBe(HTTP_OK)

    await expectWikiDeletion({ actorHeaders, page: secondPage, status: HTTP_FORBIDDEN })
  })
})
