import { describe, expect, test } from 'vite-plus/test'

import { readNativeJson } from '#api/test/response-json.ts'
import { resetRateLimitAndFetch } from '#api/test/wiki-api-fixture.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CONFLICT, HTTP_CREATED, HTTP_FORBIDDEN, HTTP_OK } from '#contracts/http-status.ts'

import {
  API,
  CreatedSourceResponse,
  emitObserved,
  expectMcpOk,
  expectStatus,
  ONE,
  seedPortalFixture,
  sendJsonAndExpect,
  SubmittedFeedbackResponse,
  TWO,
} from './replay-helpers.ts'
import type { PortalFixture } from './replay-helpers.ts'

const SCENARIO = 'triage-bulk-summary-mcp'

const seedTwoFeedbackItems = async function seedTwoFeedbackItems(
  portal: PortalFixture,
): Promise<{ firstId: string; secondId: string }> {
  const sourceRes = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/projects/${portal.projectId}/feedback-sources`,
    headers: portal.owner.headers,
    body: { name: 'Triage Source' },
    expectedStatus: HTTP_CREATED,
  })
  const { token } = await readNativeJson(sourceRes, CreatedSourceResponse)
  const submitItem = async (body: string, appVersion: string): Promise<string> => {
    const res = await resetRateLimitAndFetch(`${API}/feedback/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, appVersion, rating: 5, ratingScale: 'five_star' }),
    })
    expect(res.status).toBe(HTTP_CREATED)
    const parsed = await readNativeJson(res, SubmittedFeedbackResponse)
    return parsed.id
  }
  const firstId = await submitItem('First triage item', '1.0')
  const secondId = await submitItem('Second triage item', '2.0')
  return { firstId, secondId }
}

const runMcpTriageParity = async function runMcpTriageParity(portal: PortalFixture, secondId: string): Promise<void> {
  await expectMcpOk(portal.member, { name: 'list_feedback', arguments: { projectId: portal.projectId } })
  await expectMcpOk(portal.member, {
    name: 'update_feedback_status',
    arguments: { feedbackId: secondId, status: 'actioned' },
  })
  emitObserved({
    spec: 'FeedbackTriage',
    scenario: SCENARIO,
    action: { name: 'updateStatus', params: { role: 'Member', target: 'Second', nextStatus: 'Actioned' } },
    observed: { status1: 'Actioned', status2: 'Actioned', linked1: true, linked2: false, outcome: 'Accepted' },
  })
}

const runTriageAndBulkReview = async function runTriageAndBulkReview(
  portal: PortalFixture,
  ids: Readonly<{ firstId: string; secondId: string }>,
): Promise<void> {
  const listRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/projects/${portal.projectId}/feedback`, { headers: portal.viewer.headers }),
    HTTP_OK,
  )
  const list = await readNativeJson(listRes, ApiResults.apiListFeedback)
  expect(list.length).toBeGreaterThanOrEqual(TWO)

  const summaryRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/projects/${portal.projectId}/feedback/summary`, { headers: portal.viewer.headers }),
    HTTP_OK,
  )
  const summary = await readNativeJson(summaryRes, ApiResults.apiGetFeedbackSummary)
  expect(summary.length).toBeGreaterThanOrEqual(ONE)

  await sendJsonAndExpect({
    method: 'PATCH',
    url: `${API}/projects/${portal.projectId}/feedback/${ids.firstId}`,
    headers: portal.viewer.headers,
    body: { status: 'reviewed' },
    expectedStatus: HTTP_FORBIDDEN,
  })
  emitObserved({
    spec: 'FeedbackTriage',
    scenario: SCENARIO,
    action: { name: 'updateStatus', params: { role: 'Viewer', target: 'First', nextStatus: 'Reviewed' } },
    observed: { status1: 'New', status2: 'New', linked1: false, linked2: false, actor: 'Viewer', outcome: 'Forbidden' },
  })

  await expectMcpOk(portal.member, { name: 'convert_feedback_to_issue', arguments: { feedbackId: ids.firstId } })
  emitObserved({
    spec: 'FeedbackTriage',
    scenario: SCENARIO,
    action: { name: 'convertToIssue', params: { role: 'Member', target: 'First' } },
    observed: { status1: 'Actioned', status2: 'New', linked1: true, linked2: false, outcome: 'Accepted' },
  })

  await expectStatus(
    resetRateLimitAndFetch(`${API}/projects/${portal.projectId}/feedback/${ids.firstId}/convert-to-issue`, {
      method: 'POST',
      headers: portal.member.headers,
    }),
    HTTP_CONFLICT,
  )
  emitObserved({
    spec: 'FeedbackTriage',
    scenario: SCENARIO,
    action: { name: 'convertToIssue', params: { role: 'Member', target: 'First' } },
    observed: { status1: 'Actioned', status2: 'New', linked1: true, linked2: false, outcome: 'Conflict' },
  })

  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/projects/${portal.projectId}/feedback/bulk-mark-reviewed`,
    headers: portal.member.headers,
    body: { feedbackIds: [ids.secondId] },
    expectedStatus: HTTP_OK,
  })
  const afterBulkRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/projects/${portal.projectId}/feedback`, { headers: portal.owner.headers }),
    HTTP_OK,
  )
  const afterBulk = await readNativeJson(afterBulkRes, ApiResults.apiListFeedback)
  expect(afterBulk.find((row) => row.id === ids.firstId)?.status).toBe('actioned')
  expect(afterBulk.find((row) => row.id === ids.secondId)?.status).toBe('reviewed')
  emitObserved({
    spec: 'FeedbackTriage',
    scenario: SCENARIO,
    action: { name: 'bulkMarkReviewed', params: { role: 'Member' } },
    observed: { status1: 'Actioned', status2: 'Reviewed', linked1: true, linked2: false, outcome: 'Accepted' },
  })
}

describe('FeedbackTriage FSL conformance against native D1, REST API, and MCP', () => {
  test('replays viewer denial, convert conflict, bulk mark reviewed preserving Actioned, summary, and MCP parity', async () => {
    expect.hasAssertions()
    const portal = await seedPortalFixture()
    const ids = await seedTwoFeedbackItems(portal)
    await runTriageAndBulkReview(portal, ids)
    await runMcpTriageParity(portal, ids.secondId)
  })
})
