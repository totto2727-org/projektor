/*
 * PROJ-856: Count only the middleware's authentication dispatch. Domain operations
 * also authorize independently inside Core.
 */
import { describe, expect, test } from '@effect/vitest'

import { getCoreObservations, resetCoreObservations } from './fixture-api.ts'
import { authHeaders, seedIssueFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'

const seedObservedFixture = async function seedObservedFixture(): ReturnType<typeof seedIssueFixture> {
  const fixture = await seedIssueFixture()
  await resetCoreObservations()

  return fixture
}

const collectionUrl = (path: string, fixture: Awaited<ReturnType<typeof seedIssueFixture>>): URL => {
  const url = new URL(path, 'http://localhost')
  if (path === '/api/sprints') {
    url.searchParams.set('projectId', fixture.projectId)
  }
  if (path === '/api/files') {
    url.searchParams.set('entityType', 'issue')
    url.searchParams.set('entityId', fixture.issueId)
  }
  return url
}

describe('covers PROJ-856: middleware runs once per request', () => {
  test.each([
    ['GET', '/api/issues'],
    ['GET', '/api/wiki'],
    ['GET', '/api/sprints'],
    ['GET', '/api/task-types'],
    ['GET', '/api/task-statuses'],
    ['GET', '/api/custom-fields'],
    ['GET', '/api/files'],
  ])('%s %s authenticates once', async (method, path) => {
    const fixture = await seedObservedFixture()
    const res = await fetchNativeApi(collectionUrl(path, fixture), {
      headers: authHeaders(fixture.token, fixture.slug),
      method,
    })

    expect(res.status).toBe(200)

    const result = await getCoreObservations()

    expect(result.authenticateCalls).toBe(1)
  })

  test('handles GET /api/issues/:id authenticates once', async () => {
    const fixture = await seedObservedFixture()
    const res = await fetchNativeApi(`http://localhost/api/issues/${fixture.issueId}`, {
      headers: authHeaders(fixture.token, fixture.slug),
    })

    expect(res.status).toBe(200)

    const resolvedValue = await getCoreObservations()

    expect(resolvedValue.authenticateCalls).toBe(1)
  })

  test('handles GET /api/workspaces/:slug authenticates once', async () => {
    const fixture = await seedObservedFixture()
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${fixture.slug}`, {
      headers: authHeaders(fixture.token, fixture.slug),
    })

    expect(res.status).toBe(200)

    const observations = await getCoreObservations()

    expect(observations.authenticateCalls).toBe(1)
  })

  test('handles POST /api/issues authenticates once', async () => {
    const fixture = await seedObservedFixture()
    const res = await fetchNativeApi(
      'http://localhost/api/issues',
      requestOptionsWithBody(
        'POST',
        authHeaders(fixture.token, fixture.slug),
        JSON.stringify({ projectId: fixture.projectId, title: 'once' }),
      ),
    )

    expect(res.status).toBe(201)

    const observations = await getCoreObservations()

    expect(observations.authenticateCalls).toBe(1)
  })

  test.each(['/api/issues', '/api/wiki', '/api/files', '/api/sprints'])(
    'bare %s without credentials is still 401',
    async (path) => {
      await seedObservedFixture()
      const res = await fetchNativeApi(`http://localhost${path}`)

      expect(res.status).toBe(401)
    },
  )
})
