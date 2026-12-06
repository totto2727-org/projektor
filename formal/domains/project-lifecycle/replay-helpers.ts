import { Effect, Result, Schema } from 'effect'
import { decodeCoreReply } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'
import { expect } from 'vite-plus/test'

import { authHeaders, seedMember, seedToken, seedUser, seedWorkspaceRoles } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { resetRateLimits } from '#api/test/rate-limit-reset.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'
import { HTTP_CONFLICT, HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'

export type Actor = 'Owner' | 'Admin' | 'Ordinary'

export const apiBase = 'http://localhost'
export const replayTimeoutMs = 90_000

export interface ProjectActorFixture {
  workspace: { id: string; slug: string }
  foreignWorkspace: { id: string; slug: string }
  owner: { id: string; email: string; token: string }
  admin: { id: string; email: string; token: string }
  ordinary: { id: string; email: string; token: string }
  headersByActor: Record<Actor, Record<string, string>>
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
      console.log(`PROJEKTOR_PROJ ${JSON.stringify({ action, outcome, scenario, step })}`)
    },
  }
}

export const nativeApi = async (url: string, init?: RequestInit): Promise<Response> => {
  await resetRateLimits()
  return fetchNativeApi(url, init)
}

export const postJson = async (url: string, headers: HeadersInit, body: unknown): Promise<Response> =>
  nativeApi(url, requestOptionsWithBody('POST', headers, JSON.stringify(body)))

export const patchJson = async (url: string, headers: HeadersInit, body: unknown): Promise<Response> =>
  nativeApi(url, requestOptionsWithBody('PATCH', headers, JSON.stringify(body)))

const statusOutcomes = new Map<number, string>([
  [HTTP_CREATED, 'Created'],
  [HTTP_OK, 'Accepted'],
  [HTTP_FORBIDDEN, 'Forbidden'],
  [HTTP_NOT_FOUND, 'NotFound'],
  [HTTP_CONFLICT, 'Conflict'],
])

export const mapStatus = (status: number): string => statusOutcomes.get(status) ?? `Unexpected_${String(status)}`

export const ProjectCreatedResponse = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
  slug: Schema.String,
})

export const ProjectListResponse = Schema.Array(Schema.Struct({ id: Schema.String }))

type CoreWireEffect = Effect.Effect<string, CorePublicError>

export const runCoreOk = async (effect: CoreWireEffect): Promise<unknown> => {
  await resetRateLimits()
  return runTestEffect(decodeCoreReply(Schema.Unknown, effect))
}

export const runCoreDecoded = async <S extends Schema.Codec<unknown>>(
  schema: S,
  effect: CoreWireEffect,
): Promise<S['Type']> => {
  await resetRateLimits()
  return runTestEffect(decodeCoreReply(schema, effect))
}

export const runCoreStatus = async (effect: CoreWireEffect): Promise<number> => {
  await resetRateLimits()
  const exit = await runTestEffect(Effect.result(decodeCoreReply(Schema.Unknown, effect)))
  return Result.isSuccess(exit) ? HTTP_OK : exit.failure.status
}

export const setupProjectActors = async (): Promise<ProjectActorFixture> => {
  const { workspace, owner, member } = await seedWorkspaceRoles()
  const foreign = await seedWorkspaceRoles()
  const adminUser = await seedUser(`proj-admin-${workspace.slug}@example.com`)
  await seedMember(workspace.id, adminUser.id, 'admin')
  const adminToken = await seedToken(workspace.id, adminUser.id)
  const ownerEntry = { email: owner.user.email, id: owner.user.id, token: owner.token }
  const adminEntry = { email: adminUser.email, id: adminUser.id, token: adminToken }
  const ordinaryEntry = { email: member.user.email, id: member.user.id, token: member.token }
  return {
    admin: adminEntry,
    foreignWorkspace: foreign.workspace,
    headersByActor: {
      Admin: authHeaders(adminEntry.token, workspace.slug),
      Ordinary: authHeaders(ordinaryEntry.token, workspace.slug),
      Owner: authHeaders(ownerEntry.token, workspace.slug),
    },
    ordinary: ordinaryEntry,
    owner: ownerEntry,
    workspace,
  }
}

export const grantMemberProjectAccess = async (
  ctx: ProjectActorFixture,
  projectId: string,
  role: 'viewer' | 'member',
): Promise<void> => {
  const gBase = `${apiBase}/api/workspaces/${ctx.workspace.slug}/groups`
  const gRes = await postJson(gBase, ctx.headersByActor.Owner, { name: `grant-${projectId}` })
  expect(gRes.status).toBe(HTTP_CREATED)
  const { id: groupId } = await readNativeJson(gRes, IdResponse)
  const addRes = await postJson(`${gBase}/${groupId}/members`, ctx.headersByActor.Owner, { userId: ctx.ordinary.id })
  expect(addRes.status).toBe(HTTP_CREATED)
  const putRes = await nativeApi(
    `${gBase}/${groupId}/grants`,
    requestOptionsWithBody('PUT', ctx.headersByActor.Owner, JSON.stringify({ projectId, role })),
  )
  expect(putRes.status).toBe(HTTP_OK)
}

export const assertListContains = async (
  headers: Record<string, string>,
  projectId: string,
  includeArchived: boolean,
): Promise<boolean> => {
  const res = await nativeApi(`${apiBase}/api/projects?includeArchived=${String(includeArchived)}`, { headers })
  expect(res.status).toBe(HTTP_OK)
  const items = await readNativeJson(res, ProjectListResponse)
  return items.some((item) => item.id === projectId)
}
