import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { readNativeJson } from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

describe('issues KV cache', () => {
  /*
   * PROJ-359: ref lookups ("PROJ-42", the primary MCP agent read path) resolve
   * via fetchIssueByRef rather than the id-keyed cache check at the top of
   * getIssue, so they never got any cache benefit before this fix.
   */
  test('getIssue by ref: row is always fresh; rollup/custom fields come from the KV cache (PROJ-863)', async () => {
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
        JSON.stringify({ projectId, title: 'Cache me by ref' }),
      ),
    )
    const { id, number } = await readNativeJson(createRes, Schema.Struct({ id: Schema.String, number: Schema.Number }))
    const ref = `PROJ-${number}`

    // First GET by ref populates KV cache
    const first = await fetchNativeApi(`http://localhost/api/issues/${ref}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })
    const firstIssue = await readNativeJson(first, Schema.Struct({ title: Schema.String }))
    expect(firstIssue.title).toBe('Cache me by ref')

    // Change the row AND add a child behind the service's back: the row is re-read
    // (fresh title), the rollup comes from the cache (child not counted yet).
    await env.DB.prepare("UPDATE issues SET title = 'D1 was read' WHERE id = ?").bind(id).run()
    await env.DB.prepare(
      `INSERT INTO issues (id, workspace_id, project_id, number, title, status, priority, labels,
			   parent_id, created_by_id, created_at, updated_at)
			 SELECT ?, workspace_id, project_id, number + 1000, 'sneaky child', 'todo', 'none', '[]',
			   id, created_by_id, created_at, updated_at FROM issues WHERE id = ?`,
    )
      .bind(await runTestEffect(fixtureUuid), id)
      .run()

    // Second GET by ref should return the cached value, not the corrupted D1 row
    const second = await fetchNativeApi(`http://localhost/api/issues/${ref}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Workspace-Slug': slug,
        'Content-Type': 'application/json',
      },
    })
    const secondIssue = await readNativeJson(
      second,
      Schema.Struct({ rollup: Schema.Struct({ total: Schema.Number }), title: Schema.String }),
    )
    expect(secondIssue.title).toBe('D1 was read')
    expect(secondIssue.rollup.total).toBe(0)
  })
})
