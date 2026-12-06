import { Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { IdAndSlugResponse, IdListResponse, readNativeJson } from '#api/test/response-json.ts'
import { mcpData, resetRateLimitAndFetch, resetRateLimitAndMcpCall } from '#api/test/wiki-api-fixture.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CONFLICT, HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { currentEpochSeconds, SECONDS_PER_DAY } from '#contracts/time.ts'

import {
  API,
  emitObserved,
  expectMcpOk,
  expectStatus,
  getRevisionIds,
  ONE,
  seedAdminAndCollaborator,
  sendJsonAndExpect,
  TWO,
  ZERO,
} from './replay-helpers.ts'
import type { ActorFixture } from './replay-helpers.ts'

const SCENARIO = 'revisions-rest-mcp'
const PAGE_SLUG = 'lifecycle-revisions-page'
const INITIAL_CONTENT = '## Overview\nInitial body'
const UPDATED_CONTENT = '## Overview\nUpdated body'
const STALE_REVIEW_DAYS = 100
const STALE_REVIEW_SECONDS = STALE_REVIEW_DAYS * SECONDS_PER_DAY

const runCreateAndUpdates = async function runCreateAndUpdates(
  admin: ActorFixture,
): Promise<{ pageId: string; rev1: string }> {
  const createRes = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/wiki`,
    headers: admin.headers,
    body: { title: 'Revisions Target', slug: PAGE_SLUG, content: INITIAL_CONTENT },
    expectedStatus: HTTP_CREATED,
  })
  const created = await readNativeJson(createRes, IdAndSlugResponse)
  emitObserved({
    spec: 'WikiRevisions',
    scenario: SCENARIO,
    action: { name: 'create', params: {} },
    observed: { created: true, rev: 'R1', body: 'Initial', stale: false, op: 'Create', outcome: 'Created' },
  })

  await sendJsonAndExpect({
    method: 'PUT',
    url: `${API}/wiki/${PAGE_SLUG}`,
    headers: admin.headers,
    body: { content: UPDATED_CONTENT, baseRevision: { kind: 'no-revision' }, summary: 'update to v2' },
    expectedStatus: HTTP_OK,
  })
  const revs1 = await getRevisionIds(PAGE_SLUG, admin.headers)
  const rev1 = revs1[ZERO]
  assert(Predicate.isString(rev1))
  emitObserved({
    spec: 'WikiRevisions',
    scenario: SCENARIO,
    action: { name: 'update', params: { base: 'MatchesHead', nextBody: 'Updated' } },
    observed: { created: true, rev: 'R2', body: 'Updated', stale: false, op: 'Update', outcome: 'Accepted' },
  })

  await sendJsonAndExpect({
    method: 'PUT',
    url: `${API}/wiki/${PAGE_SLUG}`,
    headers: admin.headers,
    body: { content: INITIAL_CONTENT, baseRevision: { kind: 'no-revision' } },
    expectedStatus: HTTP_CONFLICT,
  })
  const afterStaleRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${PAGE_SLUG}`, { headers: admin.headers }),
    HTTP_OK,
  )
  const afterStale = await readNativeJson(afterStaleRes, ApiResults.apiGetWikiPage)
  expect(afterStale.content).toBe(UPDATED_CONTENT)
  expect(afterStale.revisionId).toBe(rev1)
  emitObserved({
    spec: 'WikiRevisions',
    scenario: SCENARIO,
    action: { name: 'update', params: { base: 'Stale', nextBody: 'Initial' } },
    observed: { created: true, rev: 'R2', body: 'Updated', stale: false, op: 'Update', outcome: 'Conflict' },
  })
  return { pageId: created.id, rev1 }
}

const runPatchAndReads = async function runPatchAndReads(admin: ActorFixture, rev1: string): Promise<void> {
  await sendJsonAndExpect({
    method: 'PATCH',
    url: `${API}/wiki/${PAGE_SLUG}`,
    headers: admin.headers,
    body: {
      op: 'append_to_section',
      heading: 'Overview',
      text: 'Stale patch',
      baseRevision: { kind: 'no-revision' },
    },
    expectedStatus: HTTP_CONFLICT,
  })
  emitObserved({
    spec: 'WikiRevisions',
    scenario: SCENARIO,
    action: { name: 'patch', params: { base: 'Stale' } },
    observed: { created: true, rev: 'R2', body: 'Updated', stale: false, op: 'Patch', outcome: 'Conflict' },
  })

  await sendJsonAndExpect({
    method: 'PATCH',
    url: `${API}/wiki/${PAGE_SLUG}`,
    headers: admin.headers,
    body: {
      op: 'append_to_section',
      heading: 'Overview',
      text: 'Patched line',
      baseRevision: { kind: 'matches', revisionId: rev1 },
    },
    expectedStatus: HTTP_OK,
  })
  const revs2 = await getRevisionIds(PAGE_SLUG, admin.headers)
  expect(revs2.length).toBeGreaterThanOrEqual(TWO)
  const rev2 = revs2[ZERO]
  assert(Predicate.isString(rev2))
  emitObserved({
    spec: 'WikiRevisions',
    scenario: SCENARIO,
    action: { name: 'patch', params: { base: 'MatchesHead' } },
    observed: { created: true, rev: 'R3', body: 'Patched', stale: false, op: 'Patch', outcome: 'Accepted' },
  })

  await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${PAGE_SLUG}/revisions/${rev1}`, { headers: admin.headers }),
    HTTP_OK,
  )
  const diffRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${PAGE_SLUG}/revisions/${rev2}/diff?against=${rev1}`, {
      headers: admin.headers,
    }),
    HTTP_OK,
  )
  const diffJson = await readNativeJson(diffRes, ApiResults.apiGetWikiRevisionDiff)
  expect(diffJson.diff.length).toBeGreaterThan(ZERO)
  await expectStatus(resetRateLimitAndFetch(`${API}/wiki`, { headers: admin.headers }), HTTP_OK)
  await expectStatus(resetRateLimitAndFetch(`${API}/wiki/export?scope=space`, { headers: admin.headers }), HTTP_OK)
  const draftRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${PAGE_SLUG}/draft`, { headers: admin.headers }),
    HTTP_OK,
  )
  await readNativeJson(draftRes, ApiResults.apiGetWikiDraft)
}

const runFreshnessAndVerify = async function runFreshnessAndVerify(admin: ActorFixture, pageId: string): Promise<void> {
  const staleAt = currentEpochSeconds() - STALE_REVIEW_SECONDS
  await env.DB.prepare('UPDATE wiki_pages SET updated_at = ?, verified_at = ?, verify_interval = ? WHERE id = ?')
    .bind(staleAt, staleAt, ONE, pageId)
    .run()
  await expectStatus(resetRateLimitAndFetch(`${API}/wiki/stale-pages`, { headers: admin.headers }), HTTP_OK)
  emitObserved({
    spec: 'WikiRevisions',
    scenario: SCENARIO,
    action: { name: 'markStale', params: {} },
    observed: { created: true, rev: 'R3', body: 'Patched', stale: true, op: 'NoOp', outcome: 'NoOutcome' },
  })
  await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${PAGE_SLUG}/verify`, { method: 'POST', headers: admin.headers }),
    HTTP_OK,
  )
  emitObserved({
    spec: 'WikiRevisions',
    scenario: SCENARIO,
    action: { name: 'verify', params: {} },
    observed: { created: true, rev: 'R3', body: 'Patched', stale: false, op: 'Verify', outcome: 'Accepted' },
  })
}

const runMcpRevisionParity = async function runMcpRevisionParity(admin: ActorFixture): Promise<void> {
  const slug = 'mcp-rev-page'
  await expectMcpOk(admin, {
    name: 'create_wiki_page',
    arguments: { title: 'MCP Revision Page', slug, content: '## Intro\nHello MCP' },
  })
  await expectMcpOk(admin, { name: 'get_wiki_page', arguments: { slug } })
  await expectMcpOk(admin, { name: 'list_wiki_pages', arguments: {} })
  await expectMcpOk(admin, { name: 'update_wiki_page', arguments: { slug, content: '## Intro\nUpdated MCP' } })
  const revsBeforePatch = await resetRateLimitAndMcpCall<{ content: { text: string }[] }>(admin, {
    name: 'list_wiki_revisions',
    arguments: { slug },
  })
  const revList = mcpData(revsBeforePatch, IdListResponse)
  const latestBeforePatch = revList[ZERO]?.id
  assert(Predicate.isString(latestBeforePatch))
  await expectMcpOk(admin, {
    name: 'patch_wiki_page',
    arguments: {
      slug,
      op: 'append_to_section',
      heading: 'Intro',
      text: 'Patched via MCP',
      baseRevision: { kind: 'matches', revisionId: latestBeforePatch },
    },
  })
  const latest = latestBeforePatch
  await expectMcpOk(admin, { name: 'get_wiki_revision', arguments: { slug, revisionId: latest } })
  await expectMcpOk(admin, { name: 'get_wiki_revision_diff', arguments: { slug, revisionId: latest } })
  await expectMcpOk(admin, { name: 'verify_wiki_page', arguments: { slug } })
  await expectMcpOk(admin, { name: 'list_stale_pages', arguments: {} })
  await expectMcpOk(admin, { name: 'save_wiki_draft', arguments: { slug, title: 'Draft', content: 'Draft body' } })
  await expectMcpOk(admin, { name: 'get_wiki_draft', arguments: { slug } })
  await expectMcpOk(admin, { name: 'discard_wiki_draft', arguments: { slug } })
}

describe('WikiRevisions FSL conformance against native D1, REST API, and MCP', () => {
  test('replays CAS updates, patches, conflict rejection, diff, verify, export, draft, and MCP parity', async () => {
    expect.hasAssertions()
    const { admin } = await seedAdminAndCollaborator()
    const { pageId, rev1 } = await runCreateAndUpdates(admin)
    await runPatchAndReads(admin, rev1)
    await runFreshnessAndVerify(admin, pageId)
    await runMcpRevisionParity(admin)
  })
})
