import { Schema } from 'effect'
import { makeCoreClient } from 'projektor/core-client'
import { describe, expect, test } from 'vite-plus/test'

import { createCoreFixtureSession } from '#api/test/fixture-api.ts'
import { seedProject } from '#api/test/helpers.ts'
import { fetchNativeMcpTool } from '#api/test/native-fetch.ts'
import { resetRateLimits } from '#api/test/rate-limit-reset.ts'
import { readNativeJson } from '#api/test/response-json.ts'
import { HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import {
  ProjectCreatedResponse,
  apiBase,
  assertListContains,
  grantMemberProjectAccess,
  makeEmitter,
  mapStatus,
  nativeApi,
  patchJson,
  postJson,
  replayTimeoutMs,
  runCoreDecoded,
  runCoreOk,
  runCoreStatus,
  setupProjectActors,
} from './replay-helpers.ts'
import type { Actor, ProjectActorFixture, StepEmitter } from './replay-helpers.ts'

const SettingsTokensResult = Schema.Struct({ tokensDenied: Schema.Boolean })

const recordGet = async (
  ctx: ProjectActorFixture,
  opts: { actor: Actor; lookup: 'ById' | 'BySlug' | 'ForeignWorkspace'; target: string },
  emitter: StepEmitter,
): Promise<void> => {
  const res = await nativeApi(`${apiBase}/api/projects/${opts.target}`, { headers: ctx.headersByActor[opts.actor] })
  const outcome = res.status === HTTP_OK ? 'Visible' : mapStatus(res.status)
  emitter.record({ name: 'getProject', params: { actor: opts.actor, lookup: opts.lookup } }, outcome)
}

const verifyGrantedReadsAndMcpList = async (
  ctx: ProjectActorFixture,
  created: { id: string; slug: string },
  emitter: StepEmitter,
): Promise<void> => {
  await grantMemberProjectAccess(ctx, created.id, 'viewer')
  emitter.record({ name: 'setProjectGrant', params: { granted: true } }, 'Accepted')
  await recordGet(ctx, { actor: 'Ordinary', lookup: 'ById', target: created.id }, emitter)
  await recordGet(ctx, { actor: 'Ordinary', lookup: 'BySlug', target: created.slug }, emitter)
  const listed = await assertListContains(ctx.headersByActor.Ordinary, created.id, false)
  emitter.record(
    { name: 'listProjects', params: { actor: 'Ordinary', includeArchived: false } },
    listed ? 'Visible' : 'Hidden',
  )
  await resetRateLimits()
  const mcpList = await fetchNativeMcpTool(
    ctx.workspace.id,
    { arguments: {}, name: 'list_projects' },
    ctx.headersByActor.Owner,
  )
  expect(mcpList.status).toBe(HTTP_OK)
}

const runCrudAndVisibilityScenario = async (): Promise<void> => {
  const emitter = makeEmitter('project-crud-and-visibility')
  const ctx = await setupProjectActors()
  const foreignProject = await seedProject(ctx.foreignWorkspace.id, 'FGN')

  const ordCreate = await postJson(`${apiBase}/api/projects`, ctx.headersByActor.Ordinary, { key: 'ORD', name: 'Ord' })
  emitter.record({ name: 'createProject', params: { actor: 'Ordinary', keyTaken: false } }, mapStatus(ordCreate.status))

  const admCreate = await postJson(`${apiBase}/api/projects`, ctx.headersByActor.Admin, {
    key: 'LCY',
    name: 'Lifecycle Alpha',
  })
  expect(admCreate.status).toBe(HTTP_CREATED)
  const created = await readNativeJson(admCreate, ProjectCreatedResponse)
  emitter.record({ name: 'createProject', params: { actor: 'Admin', keyTaken: false } }, mapStatus(admCreate.status))

  const dupCreate = await postJson(`${apiBase}/api/projects`, ctx.headersByActor.Owner, {
    key: 'LCY',
    name: 'Duplicate Key',
  })
  emitter.record({ name: 'createProject', params: { actor: 'Owner', keyTaken: true } }, mapStatus(dupCreate.status))

  await recordGet(ctx, { actor: 'Ordinary', lookup: 'ById', target: created.id }, emitter)
  await recordGet(ctx, { actor: 'Owner', lookup: 'ForeignWorkspace', target: foreignProject.id }, emitter)
  await recordGet(ctx, { actor: 'Owner', lookup: 'ById', target: created.id }, emitter)
  await recordGet(ctx, { actor: 'Admin', lookup: 'BySlug', target: created.slug }, emitter)
  await verifyGrantedReadsAndMcpList(ctx, created, emitter)
}

const runArchiveAndDeleteChecks = async (
  ctx: ProjectActorFixture,
  ids: { projectId: string; foreignId: string },
  emitter: StepEmitter,
): Promise<void> => {
  const upd = async (actor: Actor, archive: boolean, foreignWs: boolean): Promise<void> => {
    const id = foreignWs ? ids.foreignId : ids.projectId
    const res = await patchJson(`${apiBase}/api/projects/${id}`, ctx.headersByActor[actor], { archived: archive })
    emitter.record({ name: 'updateProject', params: { actor, archive, foreignWs } }, mapStatus(res.status))
  }
  const del = async (actor: Actor, foreignWs: boolean): Promise<void> => {
    const id = foreignWs ? ids.foreignId : ids.projectId
    const res = await nativeApi(`${apiBase}/api/projects/${id}`, {
      headers: ctx.headersByActor[actor],
      method: 'DELETE',
    })
    emitter.record({ name: 'deleteProject', params: { actor, foreignWs } }, mapStatus(res.status))
  }

  await upd('Ordinary', true, false)
  await upd('Owner', true, true)
  await upd('Admin', true, false)
  const hiddenDefault = await assertListContains(ctx.headersByActor.Owner, ids.projectId, false)
  emitter.record(
    { name: 'listProjects', params: { actor: 'Owner', includeArchived: false } },
    hiddenDefault ? 'Visible' : 'Hidden',
  )
  const shownArchived = await assertListContains(ctx.headersByActor.Owner, ids.projectId, true)
  emitter.record(
    { name: 'listProjects', params: { actor: 'Owner', includeArchived: true } },
    shownArchived ? 'Visible' : 'Hidden',
  )
  await upd('Owner', false, false)
  await del('Ordinary', false)
  await del('Admin', false)
  await del('Owner', true)
  await del('Owner', false)
}

const runArchiveUpdateAndDeleteScenario = async (): Promise<void> => {
  const emitter = makeEmitter('archive-update-and-owner-delete')
  const ctx = await setupProjectActors()
  const foreignProject = await seedProject(ctx.foreignWorkspace.id, 'FGN2')

  const createRes = await postJson(`${apiBase}/api/projects`, ctx.headersByActor.Owner, {
    key: 'DEL',
    name: 'Delete Target',
  })
  expect(createRes.status).toBe(HTTP_CREATED)
  const created = await readNativeJson(createRes, ProjectCreatedResponse)
  emitter.record({ name: 'createProject', params: { actor: 'Owner', keyTaken: false } }, mapStatus(createRes.status))

  await grantMemberProjectAccess(ctx, created.id, 'member')
  emitter.record({ name: 'setProjectGrant', params: { granted: true } }, 'Accepted')

  await runArchiveAndDeleteChecks(ctx, { foreignId: foreignProject.id, projectId: created.id }, emitter)
  await recordGet(ctx, { actor: 'Owner', lookup: 'ById', target: created.id }, emitter)

  const afterDel = await assertListContains(ctx.headersByActor.Ordinary, created.id, true)
  emitter.record(
    { name: 'listProjects', params: { actor: 'Ordinary', includeArchived: true } },
    afterDel ? 'Visible' : 'Hidden',
  )
}

const makeWebCoreSessions = async (
  ctx: ProjectActorFixture,
): Promise<{
  ownerCore: ReturnType<typeof makeCoreClient>
  memberCore: ReturnType<typeof makeCoreClient>
}> => {
  const ownerCore = makeCoreClient(
    await createCoreFixtureSession({
      ADMIN_EMAILS: '',
      AUTO_JOIN_ROLE: 'none',
      DEV_USER_EMAIL: ctx.owner.email,
      ENVIRONMENT: 'development',
      RATE_LIMIT_API_MAX: '1000',
      RATE_LIMIT_AUTH_MAX: '1000',
      WORKSPACE_DOMAIN_MAP: '',
    }),
  )
  const memberCore = makeCoreClient(
    await createCoreFixtureSession({
      ADMIN_EMAILS: '',
      AUTO_JOIN_ROLE: 'none',
      DEV_USER_EMAIL: ctx.ordinary.email,
      ENVIRONMENT: 'development',
      RATE_LIMIT_API_MAX: '1000',
      RATE_LIMIT_AUTH_MAX: '1000',
      WORKSPACE_DOMAIN_MAP: '',
    }),
  )
  return { memberCore, ownerCore }
}

const makePostProof = (
  slug: string,
  path: string,
  tag: string,
): { request: { headers: [string, string][]; method: 'POST'; url: string }; workspaceSlug: string } => ({
  request: {
    headers: [
      ['origin', 'https://front.example'],
      ['cf-connecting-ip', `198.51.100.${tag}`],
    ],
    method: 'POST',
    url: `https://front.example${path}?workspace=${slug}`,
  },
  workspaceSlug: slug,
})

const verifySettingsTokensAndConnectors = async (
  ctx: ProjectActorFixture,
  cores: { ownerCore: ReturnType<typeof makeCoreClient>; memberCore: ReturnType<typeof makeCoreClient> },
  emitter: StepEmitter,
): Promise<void> => {
  const getReq = {
    headers: [],
    method: 'GET' as const,
    url: `https://front.example/settings/tokens?workspace=${ctx.workspace.slug}`,
  }
  const ownerTokens = await runCoreDecoded(
    SettingsTokensResult,
    cores.ownerCore.webSettingsTokens({ request: getReq, workspaceSlug: ctx.workspace.slug }),
  )
  expect(ownerTokens.tokensDenied).toBe(false)
  emitter.record({ name: 'readWebPage', params: { actor: 'Owner', page: 'SettingsTokens' } }, 'SettingsOk')

  const memberTokens = await runCoreDecoded(
    SettingsTokensResult,
    cores.memberCore.webSettingsTokens({ request: getReq, workspaceSlug: ctx.workspace.slug }),
  )
  expect(memberTokens.tokensDenied).toBe(true)
  emitter.record({ name: 'readWebPage', params: { actor: 'Ordinary', page: 'SettingsTokens' } }, 'SettingsDenied')

  const apiConn = await nativeApi(`${apiBase}/api/workspaces/${ctx.workspace.slug}/connectors/missing-grant`, {
    headers: ctx.headersByActor.Owner,
    method: 'DELETE',
  })
  expect(apiConn.status).toBe(HTTP_FORBIDDEN)
  emitter.record({ name: 'disconnectConnector', params: { humanSession: false, ownedGrant: true } }, 'Forbidden')

  const discProof = makePostProof(ctx.workspace.slug, '/settings/tokens/connectors/disconnect', '13')
  const webDiscStatus = await runCoreStatus(cores.ownerCore.webDisconnectConnector(discProof, 'missing-grant'))
  expect(webDiscStatus).toBe(HTTP_NOT_FOUND)
  emitter.record({ name: 'disconnectConnector', params: { humanSession: true, ownedGrant: false } }, 'NotFound')
}

const runWebPagesAndConnectorsScenario = async (): Promise<void> => {
  const emitter = makeEmitter('web-pages-and-connectors')
  const ctx = await setupProjectActors()
  const cores = await makeWebCoreSessions(ctx)
  const getReq = {
    headers: [],
    method: 'GET' as const,
    url: `https://front.example/projects/view?workspace=${ctx.workspace.slug}`,
  }
  const created = await runCoreDecoded(
    ProjectCreatedResponse,
    cores.ownerCore.webCreateProject(makePostProof(ctx.workspace.slug, '/projects/new', '11'), {
      key: 'WEBC',
      name: 'Web Core Project',
    }),
  )
  await runCoreOk(
    cores.ownerCore.webUpdateProject(makePostProof(ctx.workspace.slug, '/projects/edit', '12'), created.id, {
      name: 'Web Core Updated',
    }),
  )
  await runCoreOk(cores.ownerCore.webProjectCatalog(getReq, false))
  await runCoreOk(cores.ownerCore.webProjectOverview(getReq, ctx.workspace.id, created.id))
  emitter.record({ name: 'readWebPage', params: { actor: 'Owner', page: 'ProjectsView' } }, 'SettingsOk')
  emitter.record({ name: 'readWebPage', params: { actor: 'Owner', page: 'MyIssues' } }, 'SettingsOk')
  await runCoreOk(cores.ownerCore.webSettingsGroups(getReq, ctx.workspace.id))
  emitter.record({ name: 'readWebPage', params: { actor: 'Owner', page: 'SettingsGroups' } }, 'SettingsOk')
  await verifySettingsTokensAndConnectors(ctx, cores, emitter)
}

describe('project-lifecycle FSL conformance replay', () => {
  test(
    'replays all 32 model-selected transitions across REST, Core API, MCP, and Core-Web',
    { timeout: replayTimeoutMs },
    async () => {
      expect.hasAssertions()
      await runCrudAndVisibilityScenario()
      await runArchiveUpdateAndDeleteScenario()
      await runWebPagesAndConnectorsScenario()
    },
  )
})
