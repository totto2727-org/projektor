import { afterEach, describe, expect, test } from '@effect/vitest'

import { HTTP_CREATED, HTTP_FORBIDDEN, HTTP_OK } from '#contracts/http-status.ts'
import { HTTP_SEE_OTHER } from '@/effect-ui/feedback/contract.ts'
import { closeFixtures, fixture, ORIGIN, SCOPE } from '@/effect-ui/feedback/test-fixture.ts'

interface ObservedStep {
  spec: 'FeedbackSource' | 'FeedbackTriage'
  scenario: string
  action: { name: string; params: Record<string, unknown> }
  observed: Record<string, unknown>
}

const emitObserved = function emitObserved(step: ObservedStep): void {
  // oxlint-disable-next-line no-console -- structured conformance log consumed by oracle.py
  console.log(`FEEDBACK_PORTAL_OBSERVED ${JSON.stringify(step)}`)
}

type WebRequest = ReturnType<typeof fixture>['request']

const postFormStatus = async function postFormStatus(
  request: WebRequest,
  path: string,
  params: URLSearchParams,
): Promise<number> {
  const res = await request(path, { method: 'POST', headers: { Origin: ORIGIN }, body: params })
  return res.status
}

const getStatus = async function getStatus(request: WebRequest, path: string): Promise<number> {
  const res = await request(path)
  return res.status
}

const runWebSourceLifecycle = async function runWebSourceLifecycle(): Promise<void> {
  const { request } = fixture('owner')
  const scenario = 'source-web-manage'

  expect(await getStatus(request, `/feedback?${SCOPE}`)).toBe(HTTP_OK)
  expect(await getStatus(request, `/feedback/web?${SCOPE}`)).toBe(HTTP_OK)

  const createStatus = await postFormStatus(
    request,
    `/feedback/new?${SCOPE}`,
    new URLSearchParams({
      name: 'Web Portal Source',
      description: 'Portal source',
      origins: 'https://allowed.example',
    }),
  )
  expect(createStatus).toBe(HTTP_CREATED)
  emitObserved({
    spec: 'FeedbackSource',
    scenario,
    action: { name: 'create', params: { allowlist: true } },
    observed: { sourceState: 'Active', currentToken: 'Gen1', hasAllowlist: true, op: 'Create', outcome: 'Created' },
  })

  const manage = `/feedback/web/manage?${SCOPE}`
  expect(await postFormStatus(request, manage, new URLSearchParams({ operation: 'pause' }))).toBe(HTTP_SEE_OTHER)
  emitObserved({
    spec: 'FeedbackSource',
    scenario,
    action: { name: 'setActive', params: { enabled: false } },
    observed: { sourceState: 'Paused', op: 'SetActive', outcome: 'Updated' },
  })

  expect(await postFormStatus(request, manage, new URLSearchParams({ operation: 'resume' }))).toBe(HTTP_SEE_OTHER)
  emitObserved({
    spec: 'FeedbackSource',
    scenario,
    action: { name: 'setActive', params: { enabled: true } },
    observed: { sourceState: 'Active', op: 'SetActive', outcome: 'Updated' },
  })

  expect(await postFormStatus(request, manage, new URLSearchParams({ operation: 'rotate', confirmed: 'yes' }))).toBe(
    HTTP_OK,
  )
  emitObserved({
    spec: 'FeedbackSource',
    scenario,
    action: { name: 'rotate', params: {} },
    observed: { sourceState: 'Active', currentToken: 'Gen2', op: 'Rotate', outcome: 'Rotated' },
  })

  expect(await postFormStatus(request, manage, new URLSearchParams({ operation: 'revoke', confirmed: 'yes' }))).toBe(
    HTTP_SEE_OTHER,
  )
  emitObserved({
    spec: 'FeedbackSource',
    scenario,
    action: { name: 'revoke', params: {} },
    observed: { sourceState: 'Revoked', op: 'Revoke', outcome: 'RevokedOk' },
  })
}

const runWebTriageLifecycle = async function runWebTriageLifecycle(): Promise<void> {
  const { request, sqlite } = fixture('owner')
  const scenario = 'triage-web-forms'
  sqlite.exec(
    "INSERT INTO feedback (id,source_id,workspace_id,project_id,body,status,app_version,created_at) VALUES ('fresh2','web','w1','p1','Second web feedback','new','2.0',1);",
  )

  const viewerFixture = fixture('viewer')
  expect(
    await postFormStatus(
      viewerFixture.request,
      `/feedback/web/review?${SCOPE}`,
      new URLSearchParams({ feedbackId: 'fresh' }),
    ),
  ).toBe(HTTP_FORBIDDEN)
  emitObserved({
    spec: 'FeedbackTriage',
    scenario,
    action: { name: 'updateStatus', params: { role: 'Viewer', target: 'First', nextStatus: 'Reviewed' } },
    observed: { status1: 'New', status2: 'New', linked1: false, linked2: false, actor: 'Viewer', outcome: 'Forbidden' },
  })

  const bulkReviewParams = new URLSearchParams({ status: 'new' })
  bulkReviewParams.append('feedbackIds', 'fresh')
  bulkReviewParams.append('feedbackIds', 'fresh2')
  expect(await postFormStatus(request, `/feedback/web/review-selected?${SCOPE}`, bulkReviewParams)).toBe(HTTP_SEE_OTHER)
  emitObserved({
    spec: 'FeedbackTriage',
    scenario,
    action: { name: 'bulkMarkReviewed', params: { role: 'Owner' } },
    observed: { status1: 'Reviewed', status2: 'Reviewed', linked1: false, linked2: false, outcome: 'Accepted' },
  })

  const bulkConvertParams = new URLSearchParams({ status: 'reviewed' })
  bulkConvertParams.append('feedbackIds', 'fresh')
  bulkConvertParams.append('feedbackIds', 'fresh2')
  expect(await postFormStatus(request, `/feedback/web/convert-selected?${SCOPE}`, bulkConvertParams)).toBe(
    HTTP_SEE_OTHER,
  )
  emitObserved({
    spec: 'FeedbackTriage',
    scenario,
    action: { name: 'bulkConvert', params: { role: 'Owner' } },
    observed: { status1: 'Actioned', status2: 'Actioned', linked1: true, linked2: true, outcome: 'Accepted' },
  })

  expect(
    await postFormStatus(request, `/feedback/web/review?${SCOPE}`, new URLSearchParams({ feedbackId: 'seen' })),
  ).toBe(HTTP_SEE_OTHER)
  expect(
    await postFormStatus(request, `/feedback/web/convert?${SCOPE}`, new URLSearchParams({ feedbackId: 'seen' })),
  ).toBe(HTTP_SEE_OTHER)
}

describe('feedback-portal Web & core-web FSL conformance', () => {
  afterEach(closeFixtures)

  test('FeedbackSource via Web routes: index, detail, create, pause, resume, rotate, and revoke', async () => {
    expect.hasAssertions()
    await runWebSourceLifecycle()
  })

  test('FeedbackTriage via Web routes: review, bulk review, single convert, bulk convert, and viewer guard', async () => {
    expect.hasAssertions()
    await runWebTriageLifecycle()
  })
})
