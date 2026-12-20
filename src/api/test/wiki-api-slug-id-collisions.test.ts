import { describe, test, expect } from '@effect/vitest'
import { Predicate } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, IdResponse, SlugResponse } from './response-json.ts'
import { seedWikiAdminWorkspaceFixture, resetRateLimitAndFetch } from './wiki-api-fixture.ts'
import type { WikiWorkspaceFixture } from './wiki-api-fixture.ts'

const seedAdminWikiSlugFixture = async function seedAdminWikiSlugFixture(): Promise<
  WikiWorkspaceFixture & {
    create: (body: Record<string, unknown>) => Promise<Response>
    userId: string
  }
> {
  const { token, slug, workspaceId, userId } = await seedWikiAdminWorkspaceFixture()

  const create = async function create(body: Record<string, unknown>): Promise<Response> {
    return resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify(body)),
    )
  }

  return { create, slug, token, userId, workspaceId }
}

/*
 * PROJ-812: a slug equal to another page's id must never make an id-or-slug lookup
 * hit the wrong page, and new id-shaped slugs are rejected outright.
 */
describe('wiki slug/id collisions (PROJ-812)', () => {
  test('rejects an explicit slug shaped like a dashed or undashed page id', async () => {
    const { create } = await seedAdminWikiSlugFixture()
    const dashed = await create(
      fieldsInOrder([
        ['title', 'A'],
        ['slug', await runTestEffect(fixtureUuid)],
      ]),
    )

    expect(dashed.status).toBe(400)

    const uuid = await runTestEffect(fixtureUuid)
    const hex = await create(
      fieldsInOrder([
        ['title', 'B'],
        ['slug', uuid.replaceAll('-', '')],
      ]),
    )

    expect(hex.status).toBe(400)
  })

  test('rejects renaming a page to an id-shaped slug', async () => {
    const { create, slug, token } = await seedAdminWikiSlugFixture()
    const res = await create({ title: 'Rename Me' })
    const page = await readNativeJson(res, IdResponse)
    const idShapedSlug = await runTestEffect(fixtureUuid)
    const put = await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${page.id}`,
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ slug: idShapedSlug })),
    )

    expect(put.status).toBe(400)
  })

  test('suffixes an auto-derived slug when the title is itself an id', async () => {
    const { create } = await seedAdminWikiSlugFixture()
    const id = await runTestEffect(fixtureUuid)
    const res = await create({ title: id })

    expect(res.status).toBe(201)
    await expect(readNativeJson(res, SlugResponse)).resolves.toHaveProperty('slug', `${id}-page`)
  })

  test("resolves GET, PUT and DELETE by id to the id's page when a legacy slug equals that id", async () => {
    const { slug, token, userId, workspaceId } = await seedAdminWikiSlugFixture()
    /*
     * Legacy (pre-PROJ-812) data, inserted directly since the API now refuses it: the
     * impostor row is written FIRST, so a lookup without an id preference returns it.
     */
    const target = { id: await runTestEffect(fixtureUuid) }
    const impostorId = await runTestEffect(fixtureUuid)
    const now = currentEpochSeconds()
    const insert = (id: string, pageSlug: string, title: string): D1PreparedStatement =>
      env.DB.prepare(
        `INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content,
				 parent_id, created_by_id, updated_by_id, created_at, updated_at)
				 VALUES (?, ?, NULL, ?, ?, 'body', NULL, ?, ?, ?, ?)`,
      ).bind(id, workspaceId, pageSlug, title, userId, userId, now, now)
    await env.DB.batch([insert(impostorId, target.id, 'Impostor'), insert(target.id, 'target', 'Target')])

    const get = await resetRateLimitAndFetch(`http://localhost/api/wiki/${target.id}`, {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(get, IdResponse)

    expect({ status: get.status, id: page.id }).toStrictEqual({ status: 200, id: target.id })

    const put = await resetRateLimitAndFetch(
      `http://localhost/api/wiki/${target.id}`,
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ title: 'Target Renamed' })),
    )

    expect(put.status).toBe(200)

    const del = await resetRateLimitAndFetch(`http://localhost/api/wiki/${target.id}`, {
      method: 'DELETE',
      headers: authHeaders(token, slug),
    })

    expect(del.status).toBeLessThan(300)

    const rows = await env.DB.prepare('SELECT id, title, deleted_at FROM wiki_pages WHERE id IN (?, ?)')
      .bind(target.id, impostorId)
      .all<{ id: string; title: string; deleted_at: number | null }>()
    const byId = Object.fromEntries(rows.results.map((result) => [result.id, result]))

    expect({ title: byId[target.id].title, deleted: Predicate.isNumber(byId[target.id].deleted_at) }).toStrictEqual({
      title: 'Target Renamed',
      deleted: true,
    })
    // oxlint-disable-next-line unicorn/no-null -- The untouched impostor row retains a SQL NULL deletion timestamp.
    expect(byId[impostorId]).toMatchObject({ title: 'Impostor', deleted_at: null })
  })
})
