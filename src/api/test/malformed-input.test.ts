// Malformed REST request bodies are client errors, not unhandled failures.
import { describe, expect, onTestFinished, test, vi } from '@effect/vitest'

import { HTTP_PAYLOAD_TOO_LARGE } from '#contracts/http-status.ts'
import { STRUCTURED_BODY_BUDGET } from '#contracts/structured-body-budget.ts'

import { authHeaders, seedIssueFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'

type IssueFixture = Awaited<ReturnType<typeof seedIssueFixture>>

const prepareMalformedInput = async function prepareMalformedInput(): Promise<IssueFixture> {
  const fixture = await seedIssueFixture({ role: 'owner' })
  const unhandled = vi.spyOn(console, 'error')
  onTestFinished(() => {
    const escaped = unhandled.mock.calls.filter((args: unknown[]) => args[0] === 'unhandled error')

    expect(escaped).toStrictEqual([])

    vi.restoreAllMocks()
  })
  return fixture
}

describe('covers REST: invalid JSON bodies → 400', () => {
  test.each([
    ['POST', '/api/issues'],
    ['PATCH', '/api/issues/:issueId'],
    ['POST', '/api/issues/:issueId/claim'],
    ['POST', '/api/issues/:issueId/release'],
    ['POST', '/api/issues/:issueId/comments'],
    ['POST', '/api/projects'],
    ['POST', '/api/wiki'],
    ['POST', '/api/sprints'],
    ['POST', '/api/task-types'],
    ['POST', '/api/task-statuses'],
    ['POST', '/api/custom-fields'],
    ['POST', '/api/issues/:issueId/links'],
    ['POST', '/api/agents'],
    ['POST', '/api/files/links'],
    ['POST', '/api/file-claims'],
    ['POST', '/api/agent-messages'],
    /*
     * POST /api/workspaces/:slug/tokens needs a human session (PROJ-917); its
     * malformed-body case lives in workspace-tokens.test.ts.
     */
  ])('%s %s', async (method, path) => {
    const fixture = await prepareMalformedInput()
    const url = path.replace(':issueId', fixture.issueId).replace(':slug', fixture.slug)
    const res = await fetchNativeApi(`http://localhost${url}`, {
      body: '{bad json',
      headers: authHeaders(fixture.token, fixture.slug),
      method,
    })

    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toStrictEqual({ error: { formErrors: ['Request body must be valid JSON'] } })
  })

  test.each(['"text"', '[]', 'null'])('rejects non-object JSON %s before using path-derived fields', async (body) => {
    const { issueId, slug, token } = await prepareMalformedInput()
    const res = await fetchNativeApi(`http://localhost/api/issues/${issueId}/links`, {
      body,
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toStrictEqual({
      error: { formErrors: ['Request body does not match the expected JSON shape'] },
    })
  })

  test('authenticates before parsing a workspace payload', async () => {
    const res = await fetchNativeApi('http://localhost/api/issues', { body: '{', method: 'POST' })

    expect(res.status).toBe(401)
  })

  test('rejects an oversized JSON stream without a Content-Length header', async () => {
    const { slug, token } = await seedIssueFixture({ role: 'owner' })
    const headers = new Headers(authHeaders(token, slug))
    headers.set('Content-Type', 'application/json')
    const threshold = Number(STRUCTURED_BODY_BUDGET)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(threshold).fill(32)
        controller.enqueue(chunk)
        controller.enqueue(new Uint8Array([32]))
        controller.close()
      },
    })
    const res = await fetchNativeApi('http://localhost/api/issues', { body, headers, method: 'POST' })

    expect(res.status).toBe(HTTP_PAYLOAD_TOO_LARGE)
  })
})
