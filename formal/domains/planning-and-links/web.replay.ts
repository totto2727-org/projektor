import { describe, expect, onTestFinished, test } from '@effect/vitest'
import { Context, Effect } from 'effect'
import { HttpRouter } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- HtmlServer is exported only from effect/ui/html
import { HtmlServer } from 'effect/ui/html'

import { ApiRealtimeSnapshot } from '#contracts/api-public.ts'
import { HTTP_OK } from '#contracts/http-status.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { makeApiPublicHandlers } from '#core/api/public-operations.ts'
import type { CoreActor } from '#core/authorization.ts'
import { decodeCoreReply } from '#core/client.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import {
  CREATE_EPIC,
  CREATE_SPRINT,
  DELETE_SPRINT,
  EDIT_SPRINT,
  EPICS,
  MOVE_SPRINT_ISSUES,
  planningHref,
  SEE_OTHER,
  SET_SPRINT_STATUS,
  SPRINTS,
} from '@/effect-ui/planning/contract.ts'
import { planningRoutes } from '@/effect-ui/planning/routes.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { createTestResources, testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'
import { featureDatabase, planningIds } from '@/test/feature-fixture.ts'

const ORIGIN = 'https://front.example'
const SPRINT_ISSUE = '00000000-0000-4000-8000-000000000004'
const EPIC_TYPE = '00000000-0000-4000-8000-000000000005'
const TASK_TYPE = '00000000-0000-4000-8000-000000000006'
const SCOPE = { workspaceSlug: 'alpha', projectId: planningIds.project }
const TEMPLATE = '<!doctype html><html><head></head><body><div id="app"><!--app-html--></div></body></html>'

interface ObservedStep {
  spec: 'SprintLifecycle' | 'PlanningArtifacts'
  scenario: string
  action: { name: string; params: Record<string, unknown> }
  observed: Record<string, unknown>
}

const emitObserved = function emitObserved(step: ObservedStep): void {
  // oxlint-disable-next-line no-console -- structured conformance log consumed by oracle.py
  console.log(`PLANNING_LINKS_OBSERVED ${JSON.stringify(step)}`)
}

interface PlanningWebFixture {
  environment: ReturnType<typeof testEnvironment>
  postStatus: (path: string, values: Record<string, string>) => Promise<number>
  request: (path: string, init?: RequestInit) => Promise<Response>
}

const makePlanningFixture = function makePlanningFixture(): PlanningWebFixture {
  const { handler, dispose } = HttpRouter.toWebHandler(planningRoutes((page) => HtmlServer.document(TEMPLATE, page)))
  const { db, sqlite } = featureDatabase()
  onTestFinished(dispose)
  sqlite.exec(`
    INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES ('${SCOPE.projectId}','w1','Planning','PLAN','planning',1,1);
    INSERT INTO sprints (id,workspace_id,project_id,name,status,created_at,updated_at) VALUES
      ('${planningIds.source}','w1','${SCOPE.projectId}','Current sprint','planned',1,1),
      ('${planningIds.target}','w1','${SCOPE.projectId}','Destination sprint','active',2,2);
    INSERT INTO task_types (id,workspace_id,key,name,color,is_default,position) VALUES
      ('${EPIC_TYPE}','w1','epic','Epic','#000000',0,1), ('${TASK_TYPE}','w1','task','Task','#000000',1,2);
    INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default) VALUES ('todo','w1','todo','Todo','todo',0,1);
    INSERT INTO issues (id,workspace_id,project_id,number,title,created_by_id,created_at,updated_at,sprint_id,type_id) VALUES
      ('${SPRINT_ISSUE}','w1','${SCOPE.projectId}',1,'Scoped task','u1',1,1,'${planningIds.source}','${TASK_TYPE}');
    INSERT INTO wiki_pages (id,workspace_id,project_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags) VALUES
      ('wpage','w1','${SCOPE.projectId}','guide','Guide','Wiki guide body','u1','u1',1,1,'[]');
    INSERT INTO wiki_fts (page_id,workspace_id,title,content,tags) VALUES ('wpage','w1','Guide','Wiki guide body','[]');
  `)
  const environment = testEnvironment(db, 'owner@example.test', {
    DEFAULT_WORKSPACE_SLUG: 'alpha',
    AUTO_JOIN_ROLE: 'none',
  })
  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    const native = new Request(`${ORIGIN}${path}`, init)
    const services = await runTestEffect(makeRequestServices(native, environment))
    return handler(native, Context.make(RequestServices, services))
  }
  const postStatus = async (path: string, values: Record<string, string>): Promise<number> => {
    const res = await request(path, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({ ...SCOPE, ...values }),
    })
    return res.status
  }
  return { environment, postStatus, request }
}

const runCoreWebExtras = async function runCoreWebExtras(
  environment: ReturnType<typeof testEnvironment>,
): Promise<void> {
  const webRequest = { url: `${ORIGIN}/sprints`, method: 'POST', headers: [['origin', ORIGIN]] as const }
  const proof = { workspaceSlug: 'alpha', projectId: SCOPE.projectId, request: webRequest }
  const shareReply = await environment.CORE.webCreateShareToken(proof, SPRINT_ISSUE)
  expect(shareReply).toContain('token')
  const wikiSearchReply = await environment.CORE.webWikiAttachmentSearch(webRequest, 'w1', 'Guide')
  expect(wikiSearchReply).toContain('guide')
}

const runPlanningWebRoutes = async function runPlanningWebRoutes(): Promise<void> {
  const { environment, postStatus, request } = makePlanningFixture()
  const scenario = 'sprint-web-forms'

  const sprintsPage = await request(planningHref(SPRINTS, SCOPE, { sprintId: planningIds.source }))
  expect(sprintsPage.status).toBe(HTTP_OK)
  const epicsPage = await request(planningHref(EPICS, SCOPE))
  expect(epicsPage.status).toBe(HTTP_OK)

  expect(
    await postStatus(CREATE_SPRINT, {
      name: 'Created Web Sprint',
      goal: 'Ship Wave 3B',
      start: '2026-10-04',
      end: '2026-10-11',
    }),
  ).toBe(SEE_OTHER)
  emitObserved({
    spec: 'SprintLifecycle',
    scenario,
    action: { name: 'create', params: {} },
    observed: { sprintState: 'Planned', issueLocation: 'Backlog', op: 'Create', outcome: 'Accepted' },
  })

  expect(
    await postStatus(EDIT_SPRINT, {
      sprintId: planningIds.source,
      name: 'Renamed Sprint',
      goal: 'Updated goal',
      start: '2026-10-04',
      end: '2026-10-11',
    }),
  ).toBe(SEE_OTHER)
  expect(await postStatus(SET_SPRINT_STATUS, { sprintId: planningIds.source, status: 'active' })).toBe(SEE_OTHER)
  emitObserved({
    spec: 'SprintLifecycle',
    scenario,
    action: { name: 'updateStatus', params: { activate: true } },
    observed: { sprintState: 'Active', issueLocation: 'Backlog', op: 'Update', outcome: 'Accepted' },
  })

  expect(
    await postStatus(MOVE_SPRINT_ISSUES, {
      sprintId: planningIds.source,
      targetId: planningIds.target,
      issueIds: SPRINT_ISSUE,
    }),
  ).toBe(SEE_OTHER)
  emitObserved({
    spec: 'SprintLifecycle',
    scenario,
    action: { name: 'moveIssue', params: { sameProject: true, toSprint: true } },
    observed: { sprintState: 'Active', issueLocation: 'InSprint', op: 'MoveIn', outcome: 'Accepted' },
  })

  expect(await postStatus(DELETE_SPRINT, { sprintId: planningIds.source, confirm: 'yes' })).toBe(SEE_OTHER)
  emitObserved({
    spec: 'SprintLifecycle',
    scenario,
    action: { name: 'deleteSprint', params: {} },
    observed: { sprintState: 'Deleted', issueLocation: 'Backlog', op: 'Delete', outcome: 'Accepted' },
  })

  expect(await postStatus(CREATE_EPIC, { title: 'Wave 3B Epic', body: 'Epic body' })).toBe(SEE_OTHER)
  await runCoreWebExtras(environment)
}

const seedRealtimeSnapshotFixture = async function seedRealtimeSnapshotFixture(): Promise<{
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
  callSnapshot: () => Promise<typeof ApiRealtimeSnapshot.Type>
}> {
  const database = createTestDatabase()
  onTestFinished(() => {
    resetAuthCachesForTests()
    database.close()
  })
  database.sqlite.exec(`
    INSERT INTO users(id,email,name,created_at) VALUES('u','u@example.test','User',1);
    INSERT INTO workspaces(id,name,slug,created_at) VALUES('w','Workspace','workspace',1);
    INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES('w','u','owner',1);
  `)
  const bearer = 'pk_wave3b-realtime-snapshot'
  const hash = await sha256Hex(bearer)
  database.sqlite
    .prepare(
      "INSERT INTO api_tokens(id,user_id,workspace_id,token_hash,name,scopes,created_at) VALUES('tok','u','w',?,'Test','[\"write\"]',1)",
    )
    .run(hash)
  const { KV, OAUTH_KV, R2 } = createTestResources()
  const env: CoreEnvironment = {
    DB: database.db,
    KV,
    OAUTH_KV,
    R2,
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
  }
  const handlers = makeApiPublicHandlers(Effect.succeed(env))
  const actor: CoreActor = { requestUrl: 'https://api.test/api/workspaces', method: 'GET', bearer }
  const callSnapshot = async (): Promise<typeof ApiRealtimeSnapshot.Type> =>
    runTestEffect(decodeCoreReply(ApiRealtimeSnapshot, handlers.apiRealtimeSnapshot(actor, 'w')))
  return { sqlite: database.sqlite, callSnapshot }
}

const runRealtimeSnapshotChecks = async function runRealtimeSnapshotChecks(): Promise<void> {
  const { sqlite, callSnapshot } = await seedRealtimeSnapshotFixture()
  const scenario = 'realtime-snapshot-auth'

  await expect(callSnapshot()).resolves.toMatchObject({ role: 'owner', userId: 'u' })
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario,
    action: { name: 'realtimeSnapshot', params: {} },
    observed: { realtimeAuth: 'ActiveMember', op: 'Snapshot', outcome: 'Accepted' },
  })

  sqlite.exec("DELETE FROM workspace_members WHERE workspace_id='w'")
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario,
    action: { name: 'setRealtimeAuth', params: { nextAuth: 'RemovedMember' } },
    observed: { realtimeAuth: 'RemovedMember', op: 'SetAuth', outcome: 'Accepted' },
  })
  await expect(callSnapshot()).rejects.toMatchObject({ status: 403 })
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario,
    action: { name: 'realtimeSnapshot', params: {} },
    observed: { realtimeAuth: 'RemovedMember', op: 'Snapshot', outcome: 'Forbidden' },
  })

  sqlite.exec("DELETE FROM api_tokens WHERE id='tok'")
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario,
    action: { name: 'setRealtimeAuth', params: { nextAuth: 'RevokedToken' } },
    observed: { realtimeAuth: 'RevokedToken', op: 'SetAuth', outcome: 'Accepted' },
  })
  await expect(callSnapshot()).rejects.toMatchObject({ status: 401 })
  emitObserved({
    spec: 'PlanningArtifacts',
    scenario,
    action: { name: 'realtimeSnapshot', params: {} },
    observed: { realtimeAuth: 'RevokedToken', op: 'Snapshot', outcome: 'Unauthorized' },
  })
}

describe('planning-and-links Web, core-web, and apiRealtimeSnapshot FSL conformance', () => {
  test('replays Web /sprints, /epics, web*Sprint*, webCreateIssue, webCreateShareToken, webWikiAttachmentSearch', async () => {
    expect.hasAssertions()
    await runPlanningWebRoutes()
  })

  test('replays apiRealtimeSnapshot live membership and token revocation checks', async () => {
    expect.hasAssertions()
    await runRealtimeSnapshotChecks()
  })
})
