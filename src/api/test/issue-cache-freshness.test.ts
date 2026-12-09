import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from '@effect/vitest'
import { Result, Schema } from 'effect'

import { getIssue } from '#commands/issues.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedIssue, seedIssueFixture, seedTaskStatus } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
/*
 * PROJ-863: GET of an issue never shows stale data about OTHER entities (linked
 * issues, status/type names, project key, sprint) after those change.
 */
import { IdResponse, readNativeJson } from './response-json.ts'

type IssueFixture = Awaited<ReturnType<typeof seedIssueFixture>>

interface IssueRequests {
  call: (method: string, path: string, body?: unknown) => Promise<Response>
  get: (id: string) => Promise<typeof ApiResults.apiGetIssue.Type>
}

interface IssueCacheTestContext {
  issueCache: IssueRequests & { fixture: IssueFixture; otherId: string }
}

const issueRequests = function issueRequests(fixture: IssueFixture): IssueRequests {
  const call = async (method: string, path: string, body?: unknown): Promise<Response> =>
    fetchNativeApi(
      `http://localhost${path}`,
      requestOptionsWithBody(method, authHeaders(fixture.token, fixture.slug), JSON.stringify(body)),
    )
  const get = async function get(id: string): Promise<typeof ApiResults.apiGetIssue.Type> {
    const response = await call('GET', `/api/issues/${id}`)
    return readNativeJson(response, ApiResults.apiGetIssue)
  }
  return { call, get }
}

// These tests make more calls per token than vite.config.ts's RATE_LIMIT_API_MAX.
const decodeIssueRef = Schema.decodeUnknownResult(Schema.Struct({ project_key: Schema.String, number: Schema.Finite }))

const prevApiMax = env.RATE_LIMIT_API_MAX
const raiseApiLimit = (): void => {
  env.RATE_LIMIT_API_MAX = '1000'
}
const restoreApiLimit = (): void => {
  env.RATE_LIMIT_API_MAX = prevApiMax
}
const warmIssueCache = async (context: IssueCacheTestContext & { expect: typeof expect }): Promise<void> => {
  const fixture = await seedIssueFixture({ role: 'owner' })
  const result = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, { title: 'Other' })
  const otherId = result.id
  const { call, get } = issueRequests(fixture)
  const link = await call('POST', `/api/issues/${fixture.issueId}/links`, {
    targetIssueId: otherId,
    type: 'blocks',
  })
  context.expect(link.status).toBeLessThan(300)
  // Warm the cache
  await get(fixture.issueId)
  context.issueCache = { call, fixture, get, otherId }
}

describe('fresh linked issue data', () => {
  beforeAll(raiseApiLimit)

  beforeEach<IssueCacheTestContext>(warmIssueCache)

  afterEach(() => vi.restoreAllMocks())

  afterAll(restoreApiLimit)

  test<IssueCacheTestContext>('renaming the linked issue', async ({ issueCache: { call, fixture, get, otherId } }) => {
    await call('PATCH', `/api/issues/${otherId}`, { title: 'Other (renamed)' })
    const result = await get(fixture.issueId)

    expect(result.links[0].linkedIssueTitle).toBe('Other (renamed)')
  })

  test<IssueCacheTestContext>("changing the linked issue's status", async ({
    issueCache: { call, fixture, get, otherId },
  }) => {
    const todo = await seedTaskStatus(fixture.workspaceId, { category: 'todo' })
    const done = await seedTaskStatus(fixture.workspaceId, { category: 'done' })
    await env.DB.prepare("UPDATE issues SET status_id = ?, status_category = 'todo' WHERE id = ?")
      .bind(todo.id, otherId)
      .run()
    const resolvedValue = await get(fixture.issueId)

    expect(resolvedValue.links[0].linkedIssueStatusCategory).toBe('todo')

    await call('PATCH', `/api/issues/${otherId}`, { statusId: done.id })
    const response = await get(fixture.issueId)

    expect(response.links[0].linkedIssueStatusCategory).toBe('done')
  })

  test<IssueCacheTestContext>('deleting the linked issue', async ({ issueCache: { call, fixture, get, otherId } }) => {
    await call('DELETE', `/api/issues/${otherId}`)
    const response = await get(fixture.issueId)

    expect(response.links).toStrictEqual([])
  })
})

describe('fresh status, project and sprint data', () => {
  beforeAll(raiseApiLimit)

  beforeEach<IssueCacheTestContext>(warmIssueCache)

  afterEach(() => vi.restoreAllMocks())

  afterAll(restoreApiLimit)

  test<IssueCacheTestContext>("renaming the issue's status", async ({ issueCache: { call, fixture, get } }) => {
    const st = await seedTaskStatus(fixture.workspaceId, { name: 'Doing' })
    await env.DB.prepare('UPDATE issues SET status_id = ? WHERE id = ?').bind(st.id, fixture.issueId).run()
    const response = await get(fixture.issueId)

    expect(response.status_name).toBe('Doing')

    await call('PATCH', `/api/task-statuses/${st.id}`, { name: 'In flight' })
    const apiResponse = await get(fixture.issueId)

    expect(apiResponse.status_name).toBe('In flight')
  })

  test<IssueCacheTestContext>('changing the project key', async ({ issueCache: { call, fixture, get } }) => {
    await call('PATCH', `/api/projects/${fixture.projectId}`, { key: 'NEWK' })
    const issue = await get(fixture.issueId)

    expect(issue.project_key).toBe('NEWK')
    expect(issue.url).toContain('/NEWK/')
  })

  test<IssueCacheTestContext>("deleting the issue's sprint", async ({ issueCache: { call, fixture, get } }) => {
    const created = await call('POST', '/api/sprints', { projectId: fixture.projectId, name: 'S1' })
    const sprint = await readNativeJson(created, IdResponse)

    expect(created.status).toBe(201)

    await env.DB.prepare('UPDATE issues SET sprint_id = ? WHERE id = ?').bind(sprint.id, fixture.issueId).run()
    const response = await get(fixture.issueId)

    expect(response.sprint_id).toBe(sprint.id)

    const del = await call('DELETE', `/api/sprints/${sprint.id}`)

    expect({ status: del.status, body: await del.text() }).toMatchObject({ status: 200 })

    const after = await get(fixture.issueId)

    expect(after).not.toHaveProperty('sprint_id')
  })
})

describe('covers PROJ-863: a cache hit stays cheap', () => {
  beforeAll(raiseApiLimit)

  beforeEach<IssueCacheTestContext>(warmIssueCache)

  afterEach(() => vi.restoreAllMocks())

  afterAll(restoreApiLimit)

  test<IssueCacheTestContext>('getIssue by ref makes <= 5 D1 queries on a hit', async ({ issueCache: { fixture } }) => {
    const ctx: ServiceCtx = {
      db: env.DB,
      kv: env.KV,
      r2: env.R2,
      workspaceId: fixture.workspaceId,
      userId: fixture.userId,
      role: 'owner',
    }
    const issue = await runTestEffect(getIssue(ctx, { id: fixture.issueId }))
    const { project_key, number } = Result.getOrThrow(decodeIssueRef(issue))
    const orig = env.DB.prepare.bind(env.DB)
    const preparations = vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => orig(sql))
    await runTestEffect(getIssue(ctx, { ref: `${project_key}-${number}` }))

    expect(preparations.mock.calls.length).toBeLessThanOrEqual(5)
  })
})
