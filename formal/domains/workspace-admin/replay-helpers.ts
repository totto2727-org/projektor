import { Schema } from 'effect'
import type { Effect } from 'effect'
import { decodeCoreReply } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'
import { expect } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedMember, seedToken, seedUser, seedWorkspaceRoles } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { resetRateLimits } from '#api/test/rate-limit-reset.ts'
import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_NO_CONTENT,
  HTTP_OK,
  HTTP_UNAUTHORIZED,
} from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'

export type Actor = 'Owner' | 'Admin' | 'Ordinary'
export type Grant = 'NoGrant' | 'ViewGrant' | 'EditGrant'
export type SessionKind = 'InvalidSession' | 'HumanSession' | 'ApiToken'
export type BrandUpdate = 'SetCustom' | 'ClearCustom' | 'ConflictPatch'
export type DeleteTarget = 'ValidTarget' | 'WrongSlug' | 'DefaultWorkspace' | 'HasProjects'

export const apiBase = 'http://localhost'
export const replayTimeoutMs = 90_000

export interface ActorFixture {
  workspace: { id: string; slug: string }
  owner: { id: string; email: string; token: string }
  admin: { id: string; email: string; token: string }
  ordinary: { id: string; email: string; token: string }
  headersByActor: Record<Actor, Record<string, string>>
  emailByActor: Record<Actor, string>
}

export interface StepEmitter {
  record: (action: Record<string, unknown>, outcome: string) => void
}

const stepIncrement = 1

export const makeEmitter = (scenario: string): StepEmitter => {
  const counter = { next: 0 }
  return {
    record: (action, outcome) => {
      const step = counter.next
      counter.next = step + stepIncrement
      // oxlint-disable-next-line no-console -- Emit observed runtime transitions for external FSL oracle comparison.
      console.log(`PROJEKTOR_WSADMIN ${JSON.stringify({ action, outcome, scenario, step })}`)
    },
  }
}

export const asHuman = async <T>(email: string, run: () => Promise<T>): Promise<T> => {
  const previous = env.DEV_USER_EMAIL
  env.DEV_USER_EMAIL = email
  try {
    return await run()
  } finally {
    env.DEV_USER_EMAIL = previous
  }
}

export const humanHeaders = (slug: string): Record<string, string> => ({
  'Content-Type': 'application/json',
  'X-Workspace-Slug': slug,
})

const statusOutcomes = new Map<number, string>([
  [HTTP_CREATED, 'Created'],
  [HTTP_OK, 'Accepted'],
  [HTTP_NO_CONTENT, 'Accepted'],
  [HTTP_UNAUTHORIZED, 'Unauthorized'],
  [HTTP_FORBIDDEN, 'Forbidden'],
  [HTTP_NOT_FOUND, 'NotFound'],
  [HTTP_BAD_REQUEST, 'Invalid'],
  [HTTP_CONFLICT, 'Conflict'],
])

export const mapStatus = (status: number): string => statusOutcomes.get(status) ?? `Unexpected_${String(status)}`

export const TokenCreatedResponse = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  token: Schema.String,
})

export const TokenListResponse = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
  }),
)

const GroupIdResult = Schema.Struct({ id: Schema.String })
const TokenCreatedCoreResult = Schema.Struct({ id: Schema.String, token: Schema.String })

type CoreWireEffect = Effect.Effect<string, CorePublicError>

export const runCoreOk = async (effect: CoreWireEffect): Promise<unknown> => {
  await resetRateLimits()
  return runTestEffect(decodeCoreReply(Schema.Unknown, effect))
}

export const runCoreGroupCreated = async (effect: CoreWireEffect): Promise<string> => {
  await resetRateLimits()
  const decoded = await runTestEffect(decodeCoreReply(GroupIdResult, effect))
  return decoded.id
}

export const runCoreTokenCreated = async (effect: CoreWireEffect): Promise<{ id: string; token: string }> => {
  await resetRateLimits()
  return runTestEffect(decodeCoreReply(TokenCreatedCoreResult, effect))
}

export const nativeApi = async (url: string, init?: RequestInit): Promise<Response> => {
  await resetRateLimits()
  return fetchNativeApi(url, init)
}

export const setupActors = async (): Promise<ActorFixture> => {
  const { workspace, owner, member } = await seedWorkspaceRoles()
  const adminUser = await seedUser(`admin-${workspace.slug}@example.com`)
  await seedMember(workspace.id, adminUser.id, 'admin')
  const adminToken = await seedToken(workspace.id, adminUser.id)
  const admin = { email: adminUser.email, id: adminUser.id, token: adminToken }
  const ownerEntry = { email: owner.user.email, id: owner.user.id, token: owner.token }
  const ordinaryEntry = { email: member.user.email, id: member.user.id, token: member.token }
  return {
    admin,
    emailByActor: { Admin: admin.email, Ordinary: ordinaryEntry.email, Owner: ownerEntry.email },
    headersByActor: {
      Admin: authHeaders(admin.token, workspace.slug),
      Ordinary: authHeaders(ordinaryEntry.token, workspace.slug),
      Owner: authHeaders(ownerEntry.token, workspace.slug),
    },
    ordinary: ordinaryEntry,
    owner: ownerEntry,
    workspace,
  }
}

export const seedTaskTaxonomy = async (workspaceId: string): Promise<void> => {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO task_types (id, workspace_id, key, name, icon, color, is_default, position, created_at)
       VALUES (?, ?, 'task', 'Task', 'check', '#3b82f6', 1, 0, 1)`,
    ).bind(`tt-${workspaceId}`, workspaceId),
    env.DB.prepare(
      `INSERT INTO task_statuses (id, workspace_id, key, name, category, color, is_default, position, created_at)
       VALUES (?, ?, 'todo', 'Todo', 'todo', '#6b7280', 1, 0, 1)`,
    ).bind(`ts-${workspaceId}`, workspaceId),
  ])
}

export const expectHttpStatus = async (url: string, init: RequestInit, expectedStatus: number): Promise<Response> => {
  const res = await nativeApi(url, init)
  expect(res.status).toBe(expectedStatus)
  return res
}

export const postJson = async (url: string, headers: HeadersInit, body: unknown): Promise<Response> =>
  nativeApi(url, requestOptionsWithBody('POST', headers, JSON.stringify(body)))
