// Malformed REST request bodies are client errors, not unhandled failures.
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'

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
    expect(JSON.stringify(await res.json())).toMatch(/valid JSON/u)
  })
})
