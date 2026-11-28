import { describe, test, expect } from 'vite-plus/test'

import { seedWorkspaceRoles, authHeaders } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, SlugResponse } from './response-json.ts'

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

  test('member cannot delete a wiki page (403)', async () => {
    const roles = await seedWorkspaceRoles()

    const createRes = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ content: 'content', title: 'Member Deletable' }),
      ),
    )
    const { slug: pageSlug } = await readNativeJson(createRes, SlugResponse)

    const deleteRes = await fetchNativeApi(`http://localhost/api/wiki/${pageSlug}`, {
      headers: authHeaders(roles.member.token, roles.workspace.slug),
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(403)
  })

  test('admin can delete a wiki page', async () => {
    const roles = await seedWorkspaceRoles()

    const createRes = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.member.token, roles.workspace.slug),
        JSON.stringify({ content: 'content', title: 'Admin Target' }),
      ),
    )
    const { slug: pageSlug } = await readNativeJson(createRes, SlugResponse)

    const deleteRes = await fetchNativeApi(`http://localhost/api/wiki/${pageSlug}`, {
      headers: authHeaders(roles.owner.token, roles.workspace.slug),
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(200)
  })
})
