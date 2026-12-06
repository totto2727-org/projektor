import { Predicate } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { readNativeJson } from '#api/test/response-json.ts'
import { mcpData, resetRateLimitAndFetch, resetRateLimitAndMcpCall } from '#api/test/wiki-api-fixture.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NO_CONTENT, HTTP_OK, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'

import {
  ALLOWED_ORIGIN,
  API,
  CreatedSourceResponse,
  emitObserved,
  expectMcpOk,
  expectStatus,
  FOREIGN_ORIGIN,
  RotatedTokenResponse,
  seedPortalFixture,
  sendJsonAndExpect,
  SubmittedFeedbackResponse,
} from './replay-helpers.ts'
import type { ActorFixture } from './replay-helpers.ts'

const SCENARIO = 'source-cors-rotate-revoke'

const publicSubmit = async function publicSubmit(
  args: Readonly<{ token?: string; origin?: string; body: Record<string, unknown>; expectedStatus: number }>,
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (Predicate.isString(args.token)) {
    headers.Authorization = `Bearer ${args.token}`
  }
  if (Predicate.isString(args.origin)) {
    headers.Origin = args.origin
  }
  const res = await resetRateLimitAndFetch(`${API}/feedback/submit`, {
    method: 'POST',
    headers,
    body: JSON.stringify(args.body),
  })
  expect(res.status).toBe(args.expectedStatus)
  return res
}

const runPreflightAndCreate = async function runPreflightAndCreate(
  owner: ActorFixture,
): Promise<{ sourceId: string; token1: string }> {
  const preflightRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/feedback/submit`, {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED_ORIGIN },
    }),
    HTTP_NO_CONTENT,
  )
  expect(preflightRes.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN)
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'preflight', params: { origin: 'Allowed' } },
    observed: { sourceState: 'Absent', corsHeader: true, op: 'Preflight', outcome: 'PreflightOk' },
  })

  const createRes = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/projects/${owner.projectId}/feedback-sources`,
    headers: owner.headers,
    body: { name: 'Portal Widget', allowedOrigins: [ALLOWED_ORIGIN] },
    expectedStatus: HTTP_CREATED,
  })
  const created = await readNativeJson(createRes, CreatedSourceResponse)
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'create', params: { allowlist: true } },
    observed: { sourceState: 'Active', currentToken: 'Gen1', hasAllowlist: true, op: 'Create', outcome: 'Created' },
  })

  const listRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/projects/${owner.projectId}/feedback-sources`, { headers: owner.headers }),
    HTTP_OK,
  )
  await readNativeJson(listRes, ApiResults.apiListFeedbackSources)
  const getRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/feedback-sources/${created.id}`, { headers: owner.headers }),
    HTTP_OK,
  )
  await readNativeJson(getRes, ApiResults.apiGetFeedbackSource)
  return { sourceId: created.id, token1: created.token }
}

const runCorsAndPauseChecks = async function runCorsAndPauseChecks(
  owner: ActorFixture,
  sourceId: string,
  token1: string,
): Promise<void> {
  await publicSubmit({ body: { body: 'no auth' }, expectedStatus: HTTP_UNAUTHORIZED })
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'submit', params: { cred: 'Missing', origin: 'NoOrigin', rateLimited: false } },
    observed: { acceptedCount: 'C0', corsHeader: false, op: 'Submit', outcome: 'Unauthorized' },
  })

  const okAllowed = await publicSubmit({
    token: token1,
    origin: ALLOWED_ORIGIN,
    body: { body: 'from allowed origin' },
    expectedStatus: HTTP_CREATED,
  })
  await readNativeJson(okAllowed, SubmittedFeedbackResponse)
  expect(okAllowed.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN)
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'submit', params: { cred: 'Token1', origin: 'Allowed', rateLimited: false } },
    observed: { acceptedCount: 'C1', corsHeader: true, op: 'Submit', outcome: 'Accepted' },
  })

  const okForeign = await publicSubmit({
    token: token1,
    origin: FOREIGN_ORIGIN,
    body: { body: 'from foreign origin' },
    expectedStatus: HTTP_CREATED,
  })
  expect(okForeign.headers.get('access-control-allow-origin')).toBeNull()
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'submit', params: { cred: 'Token1', origin: 'Foreign', rateLimited: false } },
    observed: { acceptedCount: 'C2', corsHeader: false, op: 'Submit', outcome: 'Accepted' },
  })

  await sendJsonAndExpect({
    method: 'PATCH',
    url: `${API}/projects/${owner.projectId}/feedback-sources/${sourceId}`,
    headers: owner.headers,
    body: { isActive: false },
    expectedStatus: HTTP_OK,
  })
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'setActive', params: { enabled: false } },
    observed: { sourceState: 'Paused', op: 'SetActive', outcome: 'Updated' },
  })

  await publicSubmit({
    token: token1,
    origin: ALLOWED_ORIGIN,
    body: { body: 'while paused' },
    expectedStatus: HTTP_FORBIDDEN,
  })
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'submit', params: { cred: 'Token1', origin: 'Allowed', rateLimited: false } },
    observed: {
      sourceState: 'Paused',
      acceptedCount: 'C2',
      corsHeader: false,
      op: 'Submit',
      outcome: 'PausedForbidden',
    },
  })
}

const runRotateAndRevokeChecks = async function runRotateAndRevokeChecks(
  owner: ActorFixture,
  sourceId: string,
  token1: string,
): Promise<void> {
  await sendJsonAndExpect({
    method: 'PATCH',
    url: `${API}/projects/${owner.projectId}/feedback-sources/${sourceId}`,
    headers: owner.headers,
    body: { isActive: true },
    expectedStatus: HTTP_OK,
  })
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'setActive', params: { enabled: true } },
    observed: { sourceState: 'Active', op: 'SetActive', outcome: 'Updated' },
  })

  const rotateRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/projects/${owner.projectId}/feedback-sources/${sourceId}/rotate`, {
      method: 'POST',
      headers: owner.headers,
    }),
    HTTP_OK,
  )
  const { token: token2 } = await readNativeJson(rotateRes, RotatedTokenResponse)
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'rotate', params: {} },
    observed: { sourceState: 'Active', currentToken: 'Gen2', op: 'Rotate', outcome: 'Rotated' },
  })

  await publicSubmit({
    token: token1,
    origin: ALLOWED_ORIGIN,
    body: { body: 'stale rotated token' },
    expectedStatus: HTTP_UNAUTHORIZED,
  })
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'submit', params: { cred: 'Token1', origin: 'Allowed', rateLimited: false } },
    observed: { currentToken: 'Gen2', corsHeader: false, op: 'Submit', outcome: 'Unauthorized' },
  })

  await publicSubmit({
    token: token2,
    origin: ALLOWED_ORIGIN,
    body: { body: 'fresh rotated token' },
    expectedStatus: HTTP_CREATED,
  })
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'submit', params: { cred: 'Token2', origin: 'Allowed', rateLimited: false } },
    observed: { currentToken: 'Gen2', corsHeader: true, op: 'Submit', outcome: 'Accepted' },
  })

  await expectStatus(
    resetRateLimitAndFetch(`${API}/projects/${owner.projectId}/feedback-sources/${sourceId}`, {
      method: 'DELETE',
      headers: owner.headers,
    }),
    HTTP_OK,
  )
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'revoke', params: {} },
    observed: { sourceState: 'Revoked', op: 'Revoke', outcome: 'RevokedOk' },
  })

  await publicSubmit({
    token: token2,
    origin: ALLOWED_ORIGIN,
    body: { body: 'after revoke' },
    expectedStatus: HTTP_UNAUTHORIZED,
  })
  emitObserved({
    spec: 'FeedbackSource',
    scenario: SCENARIO,
    action: { name: 'submit', params: { cred: 'Token2', origin: 'Allowed', rateLimited: false } },
    observed: { sourceState: 'Revoked', corsHeader: false, op: 'Submit', outcome: 'Unauthorized' },
  })
}

const runMcpSourceParity = async function runMcpSourceParity(owner: ActorFixture): Promise<void> {
  const created = await resetRateLimitAndMcpCall<{ content: { text: string }[] }>(owner, {
    name: 'create_feedback_source',
    arguments: { projectId: owner.projectId, name: 'MCP Source', allowedOrigins: [ALLOWED_ORIGIN] },
  })
  const mcpSource = mcpData(created, CreatedSourceResponse)
  await expectMcpOk(owner, { name: 'list_feedback_sources', arguments: { projectId: owner.projectId } })
  await expectMcpOk(owner, { name: 'get_feedback_source', arguments: { sourceId: mcpSource.id } })
  await expectMcpOk(owner, { name: 'update_feedback_source', arguments: { sourceId: mcpSource.id, isActive: false } })
  await expectMcpOk(owner, { name: 'rotate_feedback_source_token', arguments: { sourceId: mcpSource.id } })
  await expectMcpOk(owner, { name: 'revoke_feedback_source', arguments: { sourceId: mcpSource.id } })
}

describe('FeedbackSource FSL conformance against native D1, public CORS/POST, REST, and MCP', () => {
  test('replays preflight, allowlist CORS, pause/resume, token rotation, revocation, and MCP parity', async () => {
    expect.hasAssertions()
    const { owner } = await seedPortalFixture()
    const { sourceId, token1 } = await runPreflightAndCreate(owner)
    await runCorsAndPauseChecks(owner, sourceId, token1)
    await runRotateAndRevokeChecks(owner, sourceId, token1)
    await runMcpSourceParity(owner)
  })
})
