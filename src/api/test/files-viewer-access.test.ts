import { describe, test, expect } from '@effect/vitest'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedFilesApiFixture } from './files-test-fixture.ts'
import { seedWorkspaceRoles, authHeaders } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, IdResponse } from './response-json.ts'

describe('files API', () => {
  describe('covers PROJ-425: viewer role is denied write access', () => {
    test('handles POST /api/files rejects a viewer upload → 403', async () => {
      await seedFilesApiFixture()
      const { workspace, viewer } = await seedWorkspaceRoles()
      const form = new FormData()
      form.append('file', new File(['data'], 'f.txt', { type: 'text/plain' }))
      form.append('entityType', 'issue')
      form.append('entityId', await runTestEffect(fixtureUuid))
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${viewer.token}`, 'X-Workspace-Slug': workspace.slug },
        method: 'POST',
      })

      expect(res.status).toBe(403)
    })

    test('handles POST /api/files/links rejects a viewer → 403', async () => {
      await seedFilesApiFixture()
      const { workspace, viewer } = await seedWorkspaceRoles()
      const viewerRequestOptions = requestOptionsWithBody(
        'POST',
        {
          ...authHeaders(viewer.token, workspace.slug),
          'Content-Type': 'application/json',
        },
        JSON.stringify({
          kind: 'url',
          entityType: 'issue',
          entityId: await runTestEffect(fixtureUuid),
          url: 'https://example.com',
        }),
      )
      const res = await fetchNativeApi('http://localhost/api/files/links', viewerRequestOptions)

      expect(res.status).toBe(403)
    })

    test('handles DELETE /api/files/:id rejects a viewer → 403', async () => {
      await seedFilesApiFixture()
      const { workspace, owner, viewer } = await seedWorkspaceRoles()
      const form = new FormData()
      form.append('file', new File(['data'], 'f.txt', { type: 'text/plain' }))
      form.append('entityType', 'issue')
      form.append('entityId', await runTestEffect(fixtureUuid))
      const uploadRes = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${owner.token}`, 'X-Workspace-Slug': workspace.slug },
        method: 'POST',
      })
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const delRes = await fetchNativeApi(`http://localhost/api/files/${id}`, {
        headers: authHeaders(viewer.token, workspace.slug),
        method: 'DELETE',
      })

      expect(delRes.status).toBe(403)
    })
  })
})
