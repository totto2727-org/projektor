import { expect, describe, test } from '@effect/vitest'
import { Schema } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, IdListResponse, SlugResponse } from './response-json.ts'
import type { WikiCase } from './wiki-api-fixture.ts'
import { seedWorkspaceFixture, mcpData, mcpCall } from './wiki-api-fixture.ts'

const formerSlugRevisionsCases: WikiCase[] = [
  [
    'covers REST: GET /:slug/revisions resolves via an old (pre-rename) slug',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'Runbook' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(createRes.status).toBe(201)

      const editRes = await fetchNativeApi('http://localhost/api/wiki/runbook', {
        body: JSON.stringify({ content: 'v2' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      expect(editRes.status).toBe(200)

      const renameRes = await fetchNativeApi('http://localhost/api/wiki/runbook', {
        body: JSON.stringify({ slug: 'operations-runbook' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      expect(renameRes.status).toBe(200)

      await resetRateLimits()

      /*
       * "runbook" is now only a redirect — the old slug must still resolve here, same
       * as GET /:slug (getWikiPage).
       */
      const revRes = await fetchNativeApi('http://localhost/api/wiki/runbook/revisions', {
        headers: authHeaders(token, slug),
      })

      expect(revRes.status).toBe(200)

      const revisions = await readNativeJson(
        revRes,
        Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })).pipe(Schema.mutable),
      )

      expect(revisions.map((revision) => revision.title)).toStrictEqual(['Runbook'])
    },
  ],
  [
    'covers REST: GET /:slug/revisions/:revisionId resolves via an old (pre-rename) slug',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'v1', title: 'Playbook' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki/playbook', {
        body: JSON.stringify({ content: 'v2' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })
      const revRes = await fetchNativeApi('http://localhost/api/wiki/playbook/revisions', {
        headers: authHeaders(token, slug),
      })
      const [revision] = await readNativeJson(revRes, IdListResponse)

      await fetchNativeApi('http://localhost/api/wiki/playbook', {
        body: JSON.stringify({ slug: 'team-playbook' }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })
      await resetRateLimits()

      const detailRes = await fetchNativeApi(`http://localhost/api/wiki/playbook/revisions/${revision.id}`, {
        headers: authHeaders(token, slug),
      })

      expect(detailRes.status).toBe(200)

      const detail = await readNativeJson(detailRes, Schema.Struct({ content: Schema.String, id: Schema.String }))

      expect(detail.id).toBe(revision.id)
      expect(detail.content).toBe('v1')
    },
  ],
  [
    'covers MCP: list_wiki_revisions and get_wiki_revision resolve via an old (pre-rename) slug',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const created = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { content: 'v1', title: 'Charter' }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )
      await mcpCall(
        workspaceId,
        {
          arguments: fieldsInOrder([
            ['slug', created.slug],
            ['content', 'v2'],
          ]),
          name: 'update_wiki_page',
        },
        authHeaders(token, slug),
      )
      await resetRateLimits()
      await mcpCall(
        workspaceId,
        {
          arguments: fieldsInOrder([
            ['slug', created.slug],
            ['newSlug', 'team-charter'],
          ]),
          name: 'update_wiki_page',
        },
        authHeaders(token, slug),
      )
      await resetRateLimits()

      const revisions = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { slug: created.slug }, name: 'list_wiki_revisions' },
          authHeaders(token, slug),
        ),
        Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })).pipe(Schema.mutable),
      )

      expect(revisions).toHaveLength(1)
      expect(revisions[0].title).toBe('Charter')

      const revision = mcpData(
        await mcpCall(
          workspaceId,
          {
            arguments: fieldsInOrder([
              ['slug', created.slug],
              ['revisionId', revisions[0].id],
            ]),
            name: 'get_wiki_revision',
          },
          authHeaders(token, slug),
        ),
        Schema.Struct({ content: Schema.String, id: Schema.String }),
      )

      expect(revision.content).toBe('v1')
    },
  ],
  [
    'covers REST: DELETE /:slug resolves via an old (pre-rename) slug',
    async (): Promise<void> => {
      await seedWorkspaceFixture()
      // Deleting a workspace-level page requires admin/owner (services/wiki.ts).
      const owner = await seedFixture({ role: 'owner' })
      await fetchNativeApi(
        'http://localhost/api/wiki',
        requestOptionsWithBody(
          'POST',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({ content: 'v1', title: 'Draft Notes' }),
        ),
      )
      await fetchNativeApi(
        'http://localhost/api/wiki/draft-notes',
        requestOptionsWithBody(
          'PUT',
          authHeaders(owner.token, owner.workspace.slug),
          JSON.stringify({ slug: 'archived-notes' }),
        ),
      )
      await resetRateLimits()

      /*
       * "draft-notes" is now only a redirect — deleting by the old slug should resolve
       * to the same (renamed) page rather than 404ing.
       */
      const deleteRes = await fetchNativeApi('http://localhost/api/wiki/draft-notes', {
        headers: authHeaders(owner.token, owner.workspace.slug),
        method: 'DELETE',
      })

      expect(deleteRes.status).toBe(200)

      const body = await readNativeJson(deleteRes, Schema.Struct({ deletedCount: Schema.Number, ok: Schema.Boolean }))

      expect(body.ok).toBe(true)
      expect(body.deletedCount).toBe(1)

      const getRes = await fetchNativeApi('http://localhost/api/wiki/archived-notes', {
        headers: authHeaders(owner.token, owner.workspace.slug),
      })

      expect(getRes.status).toBe(404)
    },
  ],
]

describe('wiki revisions/delete resolve by old slug after rename (PROJ-509)', () => {
  test.for(formerSlugRevisionsCases)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
