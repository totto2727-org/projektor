import { Schema } from 'effect'
import { expect } from 'vite-plus/test'

import { authHeaders, seedGroupGrant, seedProject, seedWorkspaceRoles } from '#api/test/helpers.ts'
import { requestOptionsWithBody } from '#api/test/native-fetch.ts'
import type { McpToolRequest } from '#api/test/native-fetch.ts'
import { isMcpError, resetRateLimitAndFetch, resetRateLimitAndMcpCall } from '#api/test/wiki-api-fixture.ts'
import type { WikiWorkspaceFixture } from '#api/test/wiki-api-fixture.ts'

export const API = 'http://localhost/api'
export const ZERO = 0
export const ONE = 1
export const TWO = 2
export const ALLOWED_ORIGIN = 'https://allowed.example'
export const FOREIGN_ORIGIN = 'https://foreign.example'

export type ActorFixture = WikiWorkspaceFixture & { headers: Record<string, string>; projectId: string }

export interface PortalFixture {
  owner: ActorFixture
  member: ActorFixture
  viewer: ActorFixture
  projectId: string
}

export interface ObservedStep {
  spec: 'FeedbackSource' | 'FeedbackTriage'
  scenario: string
  action: { name: string; params: Record<string, unknown> }
  observed: Record<string, unknown>
}

export const emitObserved = function emitObserved(step: ObservedStep): void {
  // oxlint-disable-next-line no-console -- structured conformance log consumed by oracle.py
  console.log(`FEEDBACK_PORTAL_OBSERVED ${JSON.stringify(step)}`)
}

export const seedPortalFixture = async function seedPortalFixture(): Promise<PortalFixture> {
  const { workspace, owner, member, viewer } = await seedWorkspaceRoles()
  const project = await seedProject(workspace.id)
  await seedGroupGrant(workspace.id, member.user.id, project.id, 'member')
  await seedGroupGrant(workspace.id, viewer.user.id, project.id, 'viewer')
  const makeActor = (token: string): ActorFixture => ({
    workspaceId: workspace.id,
    slug: workspace.slug,
    token,
    projectId: project.id,
    headers: authHeaders(token, workspace.slug),
  })
  return {
    owner: makeActor(owner.token),
    member: makeActor(member.token),
    viewer: makeActor(viewer.token),
    projectId: project.id,
  }
}

export interface JsonRequestSpec {
  method: 'POST' | 'PATCH' | 'PUT'
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
  expectedStatus: number
}

export const sendJsonAndExpect = async function sendJsonAndExpect(spec: JsonRequestSpec): Promise<Response> {
  const opts = requestOptionsWithBody(spec.method, spec.headers, JSON.stringify(spec.body))
  const res = await resetRateLimitAndFetch(spec.url, opts)
  expect(res.status).toBe(spec.expectedStatus)
  return res
}

export const expectStatus = async function expectStatus(
  pending: Promise<Response>,
  expected: number,
): Promise<Response> {
  const res = await pending
  expect(res.status).toBe(expected)
  return res
}

export const expectMcpOk = async function expectMcpOk(
  actor: WikiWorkspaceFixture,
  request: McpToolRequest,
): Promise<void> {
  const res = await resetRateLimitAndMcpCall(actor, request)
  expect(isMcpError(res)).toBe(false)
}

export const CreatedSourceResponse = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
})

export const RotatedTokenResponse = Schema.Struct({
  token: Schema.String,
})

export const SubmittedFeedbackResponse = Schema.Struct({
  id: Schema.String,
})
