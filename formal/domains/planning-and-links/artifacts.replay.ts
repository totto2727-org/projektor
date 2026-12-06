import { describe, expect, test } from 'vite-plus/test'

import { readNativeJson } from '#api/test/response-json.ts'
import { resetRateLimitAndFetch } from '#api/test/wiki-api-fixture.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CONFLICT, HTTP_CREATED, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import {
  API,
  CreatedSourceObj,
  emitObserved,
  expectStatus,
  IdObj,
  ONE,
  seedTwoProjects,
  sendJsonAndExpect,
  ShareTokenObj,
} from './replay-helpers.ts'
import type { TwoProjectFixture } from './replay-helpers.ts'

const SCENARIO = 'artifacts-links-share-bulk'
const PNG_MAGIC_BASE64 = 'iVBORw0KGgo='
const ZERO = 0
const decodePngHeader = (): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Array.from(atob(PNG_MAGIC_BASE64), (ch) => ch.codePointAt(ZERO) ?? ZERO))

const runLinkLifecycle = async function runLinkLifecycle(fx: TwoProjectFixture): Promise<void> {
  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/issues/${fx.issueA1Id}/links`,
    headers: fx.headers,
    body: { targetIssueId: fx.foreignIssueId, type: 'blocks' },
    expectedStatus: HTTP_NOT_FOUND,
  })
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'createLink', params: { sameProject: false } },
    observed: { linkState: 'NoLink', op: 'CreateLink', outcome: 'CrossProjectRejected' },
  })

  const createRes = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/issues/${fx.issueA1Id}/links`,
    headers: fx.headers,
    body: { targetIssueId: fx.issueA2Id, type: 'blocks' },
    expectedStatus: HTTP_CREATED,
  })
  const link = await readNativeJson(createRes, IdObj)
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'createLink', params: { sameProject: true } },
    observed: { linkState: 'Linked', op: 'CreateLink', outcome: 'Accepted' },
  })

  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/issues/${fx.issueA1Id}/links`,
    headers: fx.headers,
    body: { targetIssueId: fx.issueA2Id, type: 'blocks' },
    expectedStatus: HTTP_CONFLICT,
  })
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'createLink', params: { sameProject: true } },
    observed: { linkState: 'Linked', op: 'CreateLink', outcome: 'DuplicateRejected' },
  })

  const listRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/issues/${fx.issueA1Id}/links`, { headers: fx.headers }),
    HTTP_OK,
  )
  const links = await readNativeJson(listRes, ApiResults.apiListLinksForIssue)
  expect(links.length).toBeGreaterThanOrEqual(ONE)

  await expectStatus(
    resetRateLimitAndFetch(`${API}/issues/${fx.issueA1Id}/links/${link.id}`, { method: 'DELETE', headers: fx.headers }),
    HTTP_OK,
  )
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'deleteLink', params: {} },
    observed: { linkState: 'NoLink', op: 'DeleteLink', outcome: 'Accepted' },
  })
}

const runAttachments = async function runAttachments(fx: TwoProjectFixture): Promise<void> {
  const linkAttRes = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/files/links`,
    headers: fx.headers,
    body: { kind: 'url', entityType: 'issue', entityId: fx.issueA1Id, url: 'https://example.com/spec', label: 'Spec' },
    expectedStatus: HTTP_CREATED,
  })
  const attachment = await readNativeJson(linkAttRes, IdObj)
  const listAttRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/files?entityType=issue&entityId=${fx.issueA1Id}`, { headers: fx.headers }),
    HTTP_OK,
  )
  await readNativeJson(listAttRes, ApiResults.apiListAttachments)
  const getAttRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/files/${attachment.id}/metadata`, { headers: fx.headers }),
    HTTP_OK,
  )
  await readNativeJson(getAttRes, ApiResults.apiGetAttachment)
}

const runShareLogoLifecycle = async function runShareLogoLifecycle(fx: TwoProjectFixture): Promise<void> {
  const shareCreateRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/issues/${fx.issueA1Id}/share`, { method: 'POST', headers: fx.headers }),
    HTTP_CREATED,
  )
  const { token: shareToken } = await readNativeJson(shareCreateRes, ShareTokenObj)
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'createShare', params: {} },
    observed: { shareState: 'ActiveShare', op: 'CreateShare', outcome: 'Accepted' },
  })

  await expectStatus(resetRateLimitAndFetch(`${API}/share/${shareToken}/logo`), HTTP_NOT_FOUND)
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'readShareLogo', params: {} },
    observed: { shareState: 'ActiveShare', logoPresent: false, op: 'ReadLogo', outcome: 'NotFound' },
  })

  const form = new FormData()
  form.append('file', new File([decodePngHeader()], 'logo.png', { type: 'image/png' }))
  await expectStatus(
    resetRateLimitAndFetch(`${API}/workspaces/${fx.slug}/brand/logo`, {
      method: 'POST',
      headers: { Authorization: fx.headers.Authorization, 'X-Workspace-Slug': fx.slug },
      body: form,
    }),
    HTTP_CREATED,
  )
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'setLogo', params: { present: true } },
    observed: { logoPresent: true, op: 'SetLogo', outcome: 'Accepted' },
  })

  await expectStatus(resetRateLimitAndFetch(`${API}/share/${shareToken}`), HTTP_OK)
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'readShare', params: {} },
    observed: { shareState: 'ActiveShare', op: 'ReadShare', outcome: 'Accepted' },
  })

  const logoOk = await expectStatus(resetRateLimitAndFetch(`${API}/share/${shareToken}/logo`), HTTP_OK)
  expect(logoOk.headers.get('Content-Type')).toBe('image/png')
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'readShareLogo', params: {} },
    observed: { shareState: 'ActiveShare', logoPresent: true, op: 'ReadLogo', outcome: 'Accepted' },
  })

  await expectStatus(
    resetRateLimitAndFetch(`${API}/issues/${fx.issueA1Id}/share`, { method: 'DELETE', headers: fx.headers }),
    HTTP_OK,
  )
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'revokeShare', params: {} },
    observed: { shareState: 'RevokedShare', op: 'RevokeShare', outcome: 'Accepted' },
  })

  await expectStatus(resetRateLimitAndFetch(`${API}/share/${shareToken}`), HTTP_NOT_FOUND)
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'readShare', params: {} },
    observed: { shareState: 'RevokedShare', op: 'ReadShare', outcome: 'NotFound' },
  })

  await expectStatus(resetRateLimitAndFetch(`${API}/share/${shareToken}/logo`), HTTP_NOT_FOUND)
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'readShareLogo', params: {} },
    observed: { shareState: 'RevokedShare', logoPresent: true, op: 'ReadLogo', outcome: 'NotFound' },
  })
}

const runBulkFeedbackFlow = async function runBulkFeedbackFlow(fx: TwoProjectFixture): Promise<void> {
  const srcRes = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/projects/${fx.projectAId}/feedback-sources`,
    headers: fx.headers,
    body: { name: 'Bulk Source' },
    expectedStatus: HTTP_CREATED,
  })
  const { token } = await readNativeJson(srcRes, CreatedSourceObj)
  const submitRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/feedback/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Bulk item' }),
    }),
    HTTP_CREATED,
  )
  const fb = await readNativeJson(submitRes, IdObj)

  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/projects/${fx.projectAId}/feedback/bulk-mark-reviewed`,
    headers: fx.headers,
    body: { feedbackIds: [fb.id] },
    expectedStatus: HTTP_OK,
  })
  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/projects/${fx.projectAId}/feedback/bulk-convert-to-issue`,
    headers: fx.headers,
    body: { feedbackIds: [fb.id] },
    expectedStatus: HTTP_CREATED,
  })
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'bulkConvert', params: {} },
    observed: { bulkConverted: true, op: 'BulkConvert', outcome: 'Accepted' },
  })

  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/projects/${fx.projectAId}/feedback/bulk-convert-to-issue`,
    headers: fx.headers,
    body: { feedbackIds: [fb.id] },
    expectedStatus: HTTP_CONFLICT,
  })
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario: SCENARIO,
    action: { name: 'bulkConvert', params: {} },
    observed: { bulkConverted: true, op: 'BulkConvert', outcome: 'DuplicateRejected' },
  })
}

describe('PlanningArtifacts FSL conformance against native D1 and core-api', () => {
  test('replays issue links, attachments, share token + logo + revoke, and bulk feedback review/convert', async () => {
    expect.hasAssertions()
    const fx = await seedTwoProjects()
    await runLinkLifecycle(fx)
    await runAttachments(fx)
    await runShareLogoLifecycle(fx)
    await runBulkFeedbackFlow(fx)
  })
})
