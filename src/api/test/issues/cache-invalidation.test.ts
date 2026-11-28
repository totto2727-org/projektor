import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

describe('issues KV cache', () => {
  test('updateIssue invalidates the cache so next getIssue re-fetches from D1', async () => {
    const { projectId, slug, token } = await seedProjectFixture()
    const createRes = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        {
          Authorization: `Bearer ${token}`,
          'X-Workspace-Slug': slug,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ projectId, title: 'Before update' }),
      ),
    )
    const { id } = await readNativeJson(createRes, IdResponse)

    // Warm the cache
    await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })

    // PATCH should invalidate the cache
    await fetchNativeApi(
      `http://localhost/api/issues/${id}`,
      requestOptionsWithBody(
        'PATCH',
        {
          Authorization: `Bearer ${token}`,
          'X-Workspace-Slug': slug,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ title: 'After update' }),
      ),
    )

    // Next GET must reflect the new value (fetched from D1, not stale cache)
    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ title: Schema.String }))
    expect(issue.title).toBe('After update')
  })
})
