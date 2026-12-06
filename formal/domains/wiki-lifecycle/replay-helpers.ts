import { Schema } from 'effect'
import { expect } from 'vite-plus/test'

import { authHeaders, seedMember, seedToken, seedUser, seedWorkspaceRoles } from '#api/test/helpers.ts'
import { requestOptionsWithBody } from '#api/test/native-fetch.ts'
import type { McpToolRequest } from '#api/test/native-fetch.ts'
import { IdListResponse, readNativeJson } from '#api/test/response-json.ts'
import { isMcpError, resetRateLimitAndFetch, resetRateLimitAndMcpCall } from '#api/test/wiki-api-fixture.ts'
import type { WikiWorkspaceFixture } from '#api/test/wiki-api-fixture.ts'
import { HTTP_OK } from '#contracts/http-status.ts'

export const API = 'http://localhost/api'
export const ZERO = 0
export const ONE = 1
export const TWO = 2
export const THREE = 3

export type ActorFixture = WikiWorkspaceFixture & { headers: Record<string, string>; userId: string }

export interface ObservedStep {
  spec: 'WikiRevisions' | 'WikiHierarchy' | 'WikiGraph'
  scenario: string
  action: { name: string; params: Record<string, unknown> }
  observed: Record<string, unknown>
}

export const emitObserved = function emitObserved(step: ObservedStep): void {
  // oxlint-disable-next-line no-console -- structured conformance log consumed by oracle.py
  console.log(`WIKI_LIFECYCLE_OBSERVED ${JSON.stringify(step)}`)
}

export const seedAdminAndCollaborator = async function seedAdminAndCollaborator(): Promise<{
  admin: ActorFixture
  collaborator: ActorFixture
}> {
  const { workspace, owner } = await seedWorkspaceRoles()
  const collabUser = await seedUser(`collab-${workspace.slug}@example.com`)
  await seedMember(workspace.id, collabUser.id, 'member')
  const collabToken = await seedToken(workspace.id, collabUser.id)
  return {
    admin: {
      workspaceId: workspace.id,
      slug: workspace.slug,
      token: owner.token,
      userId: owner.user.id,
      headers: authHeaders(owner.token, workspace.slug),
    },
    collaborator: {
      workspaceId: workspace.id,
      slug: workspace.slug,
      token: collabToken,
      userId: collabUser.id,
      headers: authHeaders(collabToken, workspace.slug),
    },
  }
}

export const getRevisionIds = async function getRevisionIds(
  pageSlug: string,
  headers: Record<string, string>,
): Promise<string[]> {
  const res = await resetRateLimitAndFetch(`${API}/wiki/${pageSlug}/revisions`, { headers })
  expect(res.status).toBe(HTTP_OK)
  const list = await readNativeJson(res, IdListResponse)
  return list.map((row) => row.id)
}

export const expectMcpOk = async function expectMcpOk(
  actor: WikiWorkspaceFixture,
  request: McpToolRequest,
): Promise<void> {
  const res = await resetRateLimitAndMcpCall(actor, request)
  expect(isMcpError(res)).toBe(false)
}

export const expectStatus = async function expectStatus(
  pending: Promise<Response>,
  expected: number,
): Promise<Response> {
  const res = await pending
  expect(res.status).toBe(expected)
  return res
}

export interface JsonRequestSpec {
  method: 'POST' | 'PUT' | 'PATCH'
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

export const TreeNodeList = Schema.Array(Schema.Unknown)
