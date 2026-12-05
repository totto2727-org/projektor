import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'

const PUBLISHED_PAGE_BODY = stringifyOrderedFields([
  ['title', 'Lifecycle'],
  ['slug', 'lifecycle'],
  ['content', 'Published'],
])

interface DraftFixture {
  request: (path: string, init?: RequestInit) => Promise<Response>
  save: (content: string, expectedDraftRevision: string | null) => Promise<Response>
  revision: () => Promise<string>
}
const createDraftFixture = async function createDraftFixture(): Promise<DraftFixture> {
  const fixture = await seedFixture({ role: 'admin' })
  const headers = authHeaders(fixture.token, fixture.workspace.slug)
  const request = async function request(path: string, init?: RequestInit): Promise<Response> {
    await resetRateLimits()
    return fetchNativeApi(`http://localhost/api/wiki${path}`, { ...init, headers })
  }
  const created = await request('', {
    method: 'POST',
    body: PUBLISHED_PAGE_BODY,
  })
  expect(created.status).toBe(201)
  const save = async function save(content: string, expectedDraftRevision: string | null): Promise<Response> {
    return request('/lifecycle/draft', {
      method: 'PUT',
      body: stringifyOrderedFields([
        ['title', 'Draft'],
        ['content', content],
        ['expectedDraftRevision', expectedDraftRevision],
      ]),
    })
  }
  const revision = async function revision(): Promise<string> {
    const row = await env.DB.prepare('SELECT revision FROM wiki_draft_heads WHERE workspace_id = ? AND user_id = ?')
      .bind(fixture.workspace.id, fixture.user.id)
      .first<{ revision: string }>()
    assert(row, 'Missing persisted draft head')
    return row.revision
  }
  return { request, save, revision }
}
const expectStaleDraftsRejected = async function expectStaleDraftsRejected(
  { request, save }: Pick<DraftFixture, 'request' | 'save'>,
  firstRevision: string,
  secondRevision: string,
): Promise<void> {
  const response = await save('Delayed A', firstRevision)
  expect(response.status).toBe(409)
  const apiResponse = await request('/lifecycle/draft')
  await expect(apiResponse.json()).resolves.toMatchObject({ content: 'B' })
  await expect(request('/lifecycle/draft', { method: 'DELETE' })).resolves.toHaveProperty('status', 200)
  await expect(save('Delayed B', secondRevision)).resolves.toHaveProperty('status', 409)
  // oxlint-disable-next-line unicorn/no-null -- Replaying the initial no-head precondition after discard must conflict.
  await expect(save('Delayed initial A', null)).resolves.toHaveProperty('status', 409)
}
const expectUnconditionalSave = async function expectUnconditionalSave(
  { request, save }: Pick<DraftFixture, 'request' | 'save'>,
  secondRevision: string,
): Promise<void> {
  const unconditional = await request('/lifecycle/draft', {
    method: 'PUT',
    body: stringifyOrderedFields([
      ['title', 'Draft'],
      ['content', 'Unconditional'],
    ]),
  })
  expect(unconditional.status).toBe(200)
  await expect(save('Still stale', secondRevision)).resolves.toHaveProperty('status', 409)
  await expect(request('/lifecycle/draft', { method: 'DELETE' })).resolves.toHaveProperty('status', 200)
  const discarded = await request('/lifecycle/draft')
  await expect(discarded.json()).resolves.toBeNull()
}
describe('native Wiki draft lifecycle preconditions', () => {
  test('rejects delayed writes after a newer snapshot and after a discard through API/Core/D1', async () => {
    const { request, save, revision } = await createDraftFixture()
    // oxlint-disable-next-line unicorn/no-null -- JSON null requires that this first write finds no draft head.
    const result = await save('A', null)
    expect(result.status).toBe(200)
    const firstRevision = await revision()
    const resolvedValue = await save('B', firstRevision)
    expect(resolvedValue.status).toBe(200)
    const secondRevision = await revision()
    expect(secondRevision).not.toBe(firstRevision)
    await expectStaleDraftsRejected({ request, save }, firstRevision, secondRevision)
    await expectUnconditionalSave({ request, save }, secondRevision)
  })
})
