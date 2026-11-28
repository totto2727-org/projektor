import { Schema, DateTime } from 'effect'
import { describe, test, expect } from 'vite-plus/test'

import { computeFreshness } from '#commands/wiki-freshness.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { authHeaders, seedWorkspaceRoles } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, SlugResponse, JsonListResponse, TitleListResponse } from './response-json.ts'
import type { WikiCase } from './wiki-api-fixture.ts'
import { seedWorkspaceFixture, mcpData, mcpCall } from './wiki-api-fixture.ts'

const FreshnessState = Schema.Union([Schema.Struct({ state: Schema.String }), Schema.Null])

// oxlint-disable-next-line unicorn/no-null -- An unstamped D1 page has SQL NULL for its verification timestamp, interval and status.
const unstampedPage = { verifiedAt: null, verifyInterval: null, status: null }

// PROJ-489 (R7): verification stamps + computed staleness surfacing.
describe('computeFreshness (PROJ-489)', () => {
  test('returns null when the page has neither verify_interval nor status', () => {
    expect(computeFreshness(unstampedPage)).toBeNull()
  })

  test("returns 'unverified' when verify_interval is set but verified_at is null", () => {
    expect(computeFreshness({ ...unstampedPage, verifyInterval: 30, now: 1_000_000 })).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- Wiki freshness JSON includes staleSince with a null value when no due timestamp exists.
      staleSince: null,
      state: 'unverified',
    })
  })

  test("returns 'fresh' when verify_interval hasn't elapsed since verified_at", () => {
    const now = 1_000_000
    // 10 days ago
    const verifiedAt = now - 10 * 86_400
    expect(computeFreshness({ ...unstampedPage, verifiedAt, verifyInterval: 30, now })).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- Wiki freshness JSON includes staleSince with a null value when no due timestamp exists.
      staleSince: null,
      state: 'fresh',
    })
  })

  test("returns 'stale' with staleSince once verify_interval has elapsed since verified_at", () => {
    const now = 1_000_000
    // 40 days ago
    const verifiedAt = now - 40 * 86_400
    const dueAt = verifiedAt + 30 * 86_400
    expect(computeFreshness({ ...unstampedPage, verifiedAt, verifyInterval: 30, now })).toStrictEqual({
      staleSince: dueAt,
      state: 'stale',
    })
  })

  test('treats an explicit status: stale as stale regardless of verify_interval', () => {
    expect(computeFreshness({ ...unstampedPage, status: 'stale', now: 1_000_000 })).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- Wiki freshness JSON includes staleSince with a null value when no due timestamp exists.
      staleSince: null,
      state: 'stale',
    })
  })

  test("treats an explicit status: deprecated as stale even when verify_interval hasn't elapsed yet", () => {
    const now = 1_000_000
    // Verified yesterday
    const verifiedAt = now - 1 * 86_400
    expect(computeFreshness({ verifiedAt, verifyInterval: 365, status: 'deprecated', now })).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- Wiki freshness JSON includes staleSince with a null value when no due timestamp exists.
      staleSince: null,
      state: 'stale',
    })
  })

  test('treats status: current with no verify_interval as fresh', () => {
    expect(computeFreshness({ ...unstampedPage, status: 'current', now: 1_000_000 })).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- Wiki freshness JSON includes staleSince with a null value when no due timestamp exists.
      staleSince: null,
      state: 'fresh',
    })
  })
})

const stringifyFreshnessPage = function stringifyFreshnessPage(title: string, content: string): string {
  return JSON.stringify({ title, content })
}

const today = (): string => DateTime.formatIso(DateTime.nowUnsafe()).slice(0, 10)

const overdueContent = function overdueContent(intervalDays = 30): string {
  return ['---', `verify_interval: ${intervalDays}`, 'verified_at: 2020-01-01', '---', '# Overdue page'].join('\n')
}

const freshContent = function freshContent(intervalDays = 365): string {
  return ['---', `verify_interval: ${intervalDays}`, `verified_at: ${today()}`, '---', '# Fresh page'].join('\n')
}

const unverifiedContent = function unverifiedContent(intervalDays = 30): string {
  return ['---', `verify_interval: ${intervalDays}`, '---', '# Never verified page'].join('\n')
}

const explicitStatusContent = function explicitStatusContent(status: 'stale' | 'deprecated'): string {
  return ['---', `status: ${status}`, '---', '# Explicitly flagged page'].join('\n')
}

const freshnessChecksCases: WikiCase[] = [
  [
    'covers REST GET /api/wiki/:slug returns computed freshness in the page header',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ title: 'Overdue Runbook', content: overdueContent() }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const created = await readNativeJson(createRes, SlugResponse)

      const res = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        headers: authHeaders(token, slug),
      })
      const pageShape = Schema.Struct({
        freshness: Schema.Struct({ staleSince: Schema.Union([Schema.Number, Schema.Null]), state: Schema.String }),
      })
      const page = await readNativeJson(res, pageShape)
      expect(page.freshness.state).toBe('stale')
      expect(page.freshness.staleSince).not.toBeNull()
    },
  ],
  [
    "covers REST POST /api/wiki/:slug/verify stamps verified_at/verified_by using the CALLING user's identity",
    async (): Promise<void> => {
      const { slug, token, userEmail } = await seedWorkspaceFixture()
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ title: 'Needs Verification', content: overdueContent() }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const created = await readNativeJson(createRes, SlugResponse)

      const verifyRes = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}/verify`, {
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      expect(verifyRes.status).toBe(200)
      const verified = await readNativeJson(
        verifyRes,
        Schema.Struct({
          freshness: Schema.Struct({ state: Schema.String }),
          verifiedAt: Schema.Number,
          verifiedBy: Schema.String,
        }),
      )
      expect(verified.verifiedBy).toBe(userEmail)
      // The page was overdue (verified_at 2020-01-01); verifying it now resets the clock.
      expect(verified.freshness.state).toBe('fresh')

      /*
       * The stamp is written into the page's frontmatter (not just the denormalized
       * columns), so a subsequent read reflects it without needing an unrelated edit.
       */
      const pageRes = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        headers: authHeaders(token, slug),
      })
      const page = await readNativeJson(pageRes, Schema.Struct({ content: Schema.String, verified_by: Schema.String }))
      expect(page.verified_by).toBe(userEmail)
      expect(page.content).toContain(`verified_by: ${userEmail}`)
    },
  ],
  [
    'verify_wiki_page records a revision, same as any other content edit',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ title: 'Revision Check', content: overdueContent() }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const created = await readNativeJson(createRes, SlugResponse)

      const before = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}/revisions`, {
        headers: authHeaders(token, slug),
      })
      const beforeRevisions = await readNativeJson(before, JsonListResponse)

      await fetchNativeApi(`http://localhost/api/wiki/${created.slug}/verify`, {
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const after = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}/revisions`, {
        headers: authHeaders(token, slug),
      })
      const afterRevisions = await readNativeJson(after, JsonListResponse)
      expect(afterRevisions).toHaveLength(beforeRevisions.length + 1)
    },
  ],
  /*
   * PROJ-489: verifying rewrites the whole content (frontmatter stamp + body), so it must
   * stamp the CURRENT content — a stale read would silently revert the edit before it.
   */
  [
    'handles POST /api/wiki/:slug/verify stamps on top of the latest content, never a stale snapshot',
    async (): Promise<void> => {
      const { slug, token, userEmail } = await seedWorkspaceFixture()
      const createRes = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ title: 'Edited Then Verified', content: overdueContent() }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      const created = await readNativeJson(createRes, SlugResponse)

      await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        body: JSON.stringify({ content: `${overdueContent()}\n\nBrand new paragraph.` }),
        headers: authHeaders(token, slug),
        method: 'PUT',
      })

      await fetchNativeApi(`http://localhost/api/wiki/${created.slug}/verify`, {
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const pageRes = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        headers: authHeaders(token, slug),
      })
      const page = await readNativeJson(pageRes, Schema.Struct({ content: Schema.String, verified_by: Schema.String }))
      expect(page.content).toContain('Brand new paragraph.')
      expect(page.verified_by).toBe(userEmail)
    },
  ],
  [
    'handles POST /api/wiki/:slug/verify is rejected for a viewer',
    async (): Promise<void> => {
      await seedWorkspaceFixture()
      const roles = await seedWorkspaceRoles()
      const requestOptions = requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ title: 'Viewer Guard', content: overdueContent() }),
      )
      const createRes = await fetchNativeApi('http://localhost/api/wiki', requestOptions)
      const created = await readNativeJson(createRes, SlugResponse)

      const res = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}/verify`, {
        headers: authHeaders(roles.viewer.token, roles.workspace.slug),
        method: 'POST',
      })
      expect(res.status).toBe(403)
    },
  ],
  [
    'covers MCP verify_wiki_page stamps verified_at/verified_by, parity with REST',
    async (): Promise<void> => {
      const { slug, token, userEmail, workspaceId } = await seedWorkspaceFixture()
      const created = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { title: 'MCP Verify Target', content: overdueContent() }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )

      const result = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { slug: created.slug }, name: 'verify_wiki_page' },
          authHeaders(token, slug),
        ),
        Schema.Struct({ freshness: Schema.Struct({ state: Schema.String }), verifiedBy: Schema.String }),
      )
      expect(result.verifiedBy).toBe(userEmail)
      expect(result.freshness.state).toBe('fresh')
    },
  ],
  [
    'handles GET /api/wiki/search demotes a computed-stale page below a fresh page matching the same query',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ title: 'Stale Deploy Guide', content: `${overdueContent()}\ndeploy keyword` }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ title: 'Fresh Deploy Guide', content: `${freshContent()}\ndeploy keyword` }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/search?q=deploy', {
        headers: authHeaders(token, slug),
      })
      const resultsShape = Schema.Array(
        Schema.Struct({
          freshness: FreshnessState,
          title: Schema.String,
        }),
      ).pipe(Schema.mutable)
      const results = await readNativeJson(res, resultsShape)
      expect(results.map((result) => result.title)).toStrictEqual(['Fresh Deploy Guide', 'Stale Deploy Guide'])
      expect(results[0].freshness?.state).toBe('fresh')
      expect(results[1].freshness?.state).toBe('stale')
    },
  ],
  [
    'handles GET /api/wiki/search demotes an explicitly status: deprecated page too',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({
          title: 'Deprecated Onboarding',
          content: `${explicitStatusContent('deprecated')}\nonboardingkeyword`,
        }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'onboardingkeyword', title: 'Current Onboarding' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/search?q=onboardingkeyword', {
        headers: authHeaders(token, slug),
      })
      const results = await readNativeJson(res, TitleListResponse)
      expect(results.map((result) => result.title)).toStrictEqual(['Current Onboarding', 'Deprecated Onboarding'])
    },
  ],
  /*
   * PROJ-515: decided to NOT demote "unverified" (verify_interval declared, never
   * verified) in search ranking — only in list_stale_pages (the maintenance queue).
   * A freshly authored page that opts into verification tracking shouldn't rank worse
   * than a legacy page with no frontmatter at all just for declaring an interval.
   */
  [
    'handles GET /api/wiki/search does NOT demote an unverified page below a page with no freshness signal',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      /*
       * If "unverified" were still in the demotion tier, this page would sort AFTER
       * "No Signal" below regardless of relevance, the same way a stale/deprecated page
       * is forced below a fresh one in the tests above. Giving it the stronger (title)
       * match proves the opposite: bm25 alone decides the order now.
       */
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ title: 'Securitypolicykeyword Runbook', content: unverifiedContent() }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({
          content: 'buried mention of securitypolicykeyword in the body',
          title: 'No Signal Page',
        }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/search?q=securitypolicykeyword', {
        headers: authHeaders(token, slug),
      })
      const resultsShape = Schema.Array(
        Schema.Struct({
          freshness: FreshnessState,
          title: Schema.String,
        }),
      ).pipe(Schema.mutable)
      const results = await readNativeJson(res, resultsShape)
      expect(results.map((result) => result.title)).toStrictEqual(['Securitypolicykeyword Runbook', 'No Signal Page'])
      expect(results[0].freshness?.state).toBe('unverified')
    },
  ],
  [
    'handles GET /api/wiki/stale-pages lists computed-stale, unverified, deprecated pages, excluding fresh',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: stringifyFreshnessPage('Overdue Page', overdueContent()),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki', {
        body: stringifyFreshnessPage('Never Verified Page', unverifiedContent()),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki', {
        body: stringifyFreshnessPage('Explicitly Stale Page', explicitStatusContent('stale')),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki', {
        body: stringifyFreshnessPage('Fresh Page', freshContent()),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: 'plain markdown', title: 'No Signal Page' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      // PROJ-489: 5 creates already used up this token's test-env rate limit
      // (vite.config.ts RATE_LIMIT_API_MAX=5) — reset before the read below.
      await resetRateLimits()
      const res = await fetchNativeApi('http://localhost/api/wiki/stale-pages', {
        headers: authHeaders(token, slug),
      })
      expect(res.status).toBe(200)
      const results = await readNativeJson(res, TitleListResponse)
      const titles = results.map((result) => result.title).toSorted()
      expect(titles).toStrictEqual(['Explicitly Stale Page', 'Never Verified Page', 'Overdue Page'])
    },
  ],
  [
    'covers MCP list_stale_pages returns the same result shape as REST',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      await mcpCall(
        workspaceId,
        {
          arguments: fieldsInOrder([
            ['title', 'MCP Overdue Page'],
            ['content', overdueContent()],
          ]),
          name: 'create_wiki_page',
        },
        authHeaders(token, slug),
      )
      await mcpCall(
        workspaceId,
        {
          arguments: fieldsInOrder([
            ['title', 'MCP Fresh Page'],
            ['content', freshContent()],
          ]),
          name: 'create_wiki_page',
        },
        authHeaders(token, slug),
      )

      const result = mcpData(
        await mcpCall(workspaceId, { arguments: {}, name: 'list_stale_pages' }, authHeaders(token, slug)),
        TitleListResponse,
      )
      expect(result.map((resultPage) => resultPage.title)).toContain('MCP Overdue Page')
      expect(result.map((resultPage) => resultPage.title)).not.toContain('MCP Fresh Page')
    },
  ],
]

describe('wiki freshness model (PROJ-489)', () => {
  test.for(freshnessChecksCases)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })
})
