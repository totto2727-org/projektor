// @vitest-environment jsdom

import { Context } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { afterAll, assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { featureDatabase, planningIds } from '@/features/planning/action-test-fixture.ts'
import { dateEpochStart } from '@/features/planning/helpers.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'

import {
  CREATE_EPIC,
  CREATE_SPRINT,
  DELETE_SPRINT,
  EDIT_SPRINT,
  EPICS,
  METRICS,
  MOVE_SPRINT_ISSUES,
  planningHref,
  SEE_OTHER,
  SET_SPRINT_STATUS,
  SPRINTS,
} from './contract.ts'
import { planningRoutes } from './routes.ts'

const ORIGIN = 'https://front.example'
const SPRINT_ISSUE = '00000000-0000-4000-8000-000000000004'
const EPIC_TYPE = '00000000-0000-4000-8000-000000000005'
const TASK_TYPE = '00000000-0000-4000-8000-000000000006'
const scope = { workspaceSlug: 'alpha', projectId: planningIds.project }
const draft = { name: ' Native sprint ', goal: ' Sprint goal ', start: '2026-10-04', end: '2026-10-11' }
const template = '<!doctype html><html><head></head><body><div id="app"><!--app-html--></div></body></html>'
const { handler, dispose } = HttpRouter.toWebHandler(planningRoutes((page) => HtmlServer.document(template, page)))

interface PlanningFixture {
  sqlite: ReturnType<typeof featureDatabase>['sqlite']
  request: (path: string, init?: RequestInit) => Promise<Response>
  get: (path: string, extras?: Record<string, string>) => Promise<Response>
  post: (path: string, values: Record<string, string>, origin?: string) => Promise<Response>
}

const fixture = (): PlanningFixture => {
  const { db, sqlite } = featureDatabase()
  sqlite.exec(`
    INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES ('${scope.projectId}','w1','Planning','PLAN','planning',1,1);
    INSERT INTO sprints (id,workspace_id,project_id,name,status,created_at,updated_at) VALUES
      ('${planningIds.source}','w1','${scope.projectId}','Current sprint','planned',1,1),
      ('${planningIds.target}','w1','${scope.projectId}','Destination sprint','active',2,2);
    INSERT INTO task_types (id,workspace_id,key,name,color,is_default,position) VALUES
      ('${EPIC_TYPE}','w1','epic','Epic','#000000',0,1), ('${TASK_TYPE}','w1','task','Task','#000000',1,2);
    INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default) VALUES ('todo','w1','todo','Todo','todo',0,1);
    INSERT INTO issues (id,workspace_id,project_id,number,title,created_by_id,created_at,updated_at,sprint_id,type_id) VALUES
      ('${SPRINT_ISSUE}','w1','${scope.projectId}',1,'Scoped task','u1',1,1,'${planningIds.source}','${TASK_TYPE}');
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
  const get = async (path: string, extras?: Record<string, string>): Promise<Response> =>
    request(planningHref(path, scope, extras))
  const post = async (path: string, values: Record<string, string>, origin = ORIGIN): Promise<Response> =>
    request(path, { method: 'POST', headers: { Origin: origin }, body: new URLSearchParams({ ...scope, ...values }) })
  return { get, post, request, sqlite }
}

const html = async (response: Response): Promise<Document> =>
  new DOMParser().parseFromString(await response.text(), 'text/html')

const postStatus = async (request: Promise<Response>): Promise<number> => {
  const response = await request
  return response.status
}

const pageTests = (): void => {
  describe('native planning pages with migrated Core storage', () => {
    test('offers the visible project picker and never includes foreign projects', async () => {
      const { request } = fixture()
      const picker = await html(await request(SPRINTS))
      expect(picker.querySelector(`a[href="${planningHref(SPRINTS, scope)}"]`)?.textContent).toContain('Planning')
      expect(picker.querySelector('main')?.textContent).not.toContain('Foreign')
    })

    test('renders scoped sprint and issue navigation with native forms and no client props', async () => {
      const { get } = fixture()
      const result = await get(SPRINTS, { sprintId: planningIds.source, status: 'planned' })
      const page = await html(result)
      expect({
        status: result.status,
        cache: result.headers.get('cache-control'),
        title: page.title,
        selectedIssue: page
          .querySelector(`form[action^="${MOVE_SPRINT_ISSUES}"] input[name="issueIds"]`)
          ?.getAttribute('value'),
        epics: page.querySelector(`nav a[href^="${EPICS}"]`)?.getAttribute('href'),
        hasClientProps: page.querySelector('#state')?.textContent.includes('~props'),
      }).toStrictEqual({
        status: HTTP_OK,
        cache: 'private, no-store',
        title: 'Sprints · Planning · Projektor',
        selectedIssue: SPRINT_ISSUE,
        epics: planningHref(EPICS, scope),
        hasClientProps: false,
      })
      expect(page.querySelector('main')?.textContent).toContain('Scoped task')
      expect(page.querySelector('main')?.textContent).not.toContain('Private sprint')
    })

    test('renders Core flow metrics and heatmap with the selected native GET filters', async () => {
      const { get, sqlite } = fixture()
      const day = '2026-10-04'
      sqlite
        .prepare("UPDATE issues SET status_category = 'done', done_at = ? WHERE id = ?")
        .run(dateEpochStart(day), SPRINT_ISSUE)
      const result = await get(METRICS, { since: day, until: day, granularity: 'day', prefix: 'src' })
      const page = await html(result)
      const throughput = [...page.querySelectorAll('table')].find(
        (table) => table.caption?.textContent === 'Throughput',
      )
      expect({
        status: result.status,
        title: page.title,
        since: page.querySelector('input[name="since"]')?.getAttribute('value'),
        firstBucket: throughput?.querySelector('tbody th')?.textContent,
        completed: throughput?.querySelector('tbody td')?.textContent,
      }).toStrictEqual({
        status: HTTP_OK,
        title: 'Metrics · Planning · Projektor',
        since: day,
        firstBucket: day,
        completed: '1',
      })
      expect(page.querySelector('main')?.textContent).toContain('0 distinct issues in this view.')
    })

    test('rejects invalid metrics windows without returning project data', async () => {
      const { get } = fixture()
      const result = await get(METRICS, { since: '2026-11-05', until: '2026-10-04' })
      const page = await html(result)
      expect({ status: result.status, table: Boolean(page.querySelector('table')) }).toStrictEqual({
        status: HTTP_BAD_REQUEST,
        table: false,
      })
    })
  })
}

const formTests = (): void => {
  describe('native planning forms with migrated Core storage', () => {
    test('creates, edits, and completes a sprint through native forms with post/redirect/get', async () => {
      const { get, post, request, sqlite } = fixture()
      const result = await post(CREATE_SPRINT, draft)
      const location = result.headers.get('location')
      assert(isNonEmptyText(location))
      const sprintId = new URL(location, ORIGIN).searchParams.get('sprintId')
      assert(isNonEmptyText(sprintId))
      const created = await html(await request(location))
      const edited = await post(EDIT_SPRINT, {
        ...draft,
        sprintId,
        name: 'Changed sprint',
        goal: '',
        start: '',
        end: '',
      })
      const completed = await post(SET_SPRINT_STATUS, { sprintId, status: 'completed' })
      expect({
        create: result.status,
        created: created.querySelector('h2')?.textContent,
        edit: edited.status,
        complete: completed.status,
      }).toStrictEqual({ create: SEE_OTHER, created: 'Native sprint', edit: SEE_OTHER, complete: SEE_OTHER })
      const page = await html(await get(SPRINTS, { status: 'completed' }))
      expect(page.querySelector('main')?.textContent).toContain('Changed sprint')
      expect(page.querySelector('main')?.textContent).not.toContain('Current sprint')
      expect(sqlite.prepare('SELECT goal FROM sprints WHERE id=?').get(sprintId)?.goal).toBeNull()
    })

    test('moves a single issue from its source and deletes a sprint only with confirmation', async () => {
      const { post, sqlite } = fixture()
      const selected = { sprintId: planningIds.source, targetId: planningIds.target, issueIds: SPRINT_ISSUE }
      const moved = await postStatus(post(MOVE_SPRINT_ISSUES, selected))
      const current = sqlite.prepare('SELECT sprint_id FROM issues WHERE id=?').get(SPRINT_ISSUE)?.sprint_id
      const repeated = await postStatus(post(MOVE_SPRINT_ISSUES, selected))
      const unconfirmed = await postStatus(post(DELETE_SPRINT, { sprintId: planningIds.target }))
      const deleted = await postStatus(post(DELETE_SPRINT, { sprintId: planningIds.target, confirm: 'yes' }))
      expect({ moved, current, repeated, unconfirmed, deleted }).toStrictEqual({
        moved: SEE_OTHER,
        current: planningIds.target,
        repeated: HTTP_NOT_FOUND,
        unconfirmed: HTTP_BAD_REQUEST,
        deleted: SEE_OTHER,
      })
      expect(sqlite.prepare('SELECT sprint_id FROM issues WHERE id=?').get(SPRINT_ISSUE)?.sprint_id).toBeNull()
    })

    test('creates only the server-authorized epic type and filters scoped epic rows', async () => {
      const { get, post, sqlite } = fixture()
      const result = await post(CREATE_EPIC, { title: 'Native epic', body: 'Description', typeId: TASK_TYPE })
      const epic = sqlite.prepare("SELECT type_id, project_id FROM issues WHERE title='Native epic'").get()
      expect({
        status: result.status,
        location: result.headers.get('location'),
        actualType: epic?.type_id,
        actualProject: epic?.project_id,
      }).toStrictEqual({
        status: SEE_OTHER,
        location: planningHref(EPICS, scope),
        actualType: EPIC_TYPE,
        actualProject: scope.projectId,
      })
      const page = await html(await get(EPICS))
      const filtered = await html(await get(EPICS, { priority: 'urgent' }))
      expect(page.querySelector('table')?.textContent).toContain('Native epic')
      expect(page.querySelector('table')?.textContent).not.toContain('Scoped task')
      expect(filtered.querySelector('main')?.textContent).toContain('No epics match')
    })
  })
}

const authorizationTests = (): void => {
  describe('native planning authorization with migrated Core storage', () => {
    test('rejects forged origin, workspace, and unrelated sprint targets', async () => {
      const { get, post } = fixture()
      const origin = await postStatus(post(CREATE_SPRINT, draft, 'https://other.example'))
      const workspace = await postStatus(post(CREATE_SPRINT, { ...draft, workspaceSlug: 'beta' }))
      const wrongProjectSprint = await postStatus(post(EDIT_SPRINT, { ...draft, sprintId: 's1' }))
      const wrongWorkspaceSprint = await postStatus(get(SPRINTS, { sprintId: 'foreign-sprint' }))
      expect({ origin, workspace, wrongProjectSprint, wrongWorkspaceSprint }).toStrictEqual({
        origin: HTTP_FORBIDDEN,
        workspace: HTTP_FORBIDDEN,
        wrongProjectSprint: HTTP_NOT_FOUND,
        wrongWorkspaceSprint: HTTP_NOT_FOUND,
      })
    })

    test('permits planning reads for a read-only project grant and refuses both mutations', async () => {
      const { get, post, sqlite } = fixture()
      sqlite.exec(`
      UPDATE workspace_members SET role='member' WHERE user_id='u1';
      INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g1','w1','Team',1);
      INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1);
      INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','${scope.projectId}','viewer');
    `)
      const read = await postStatus(get(SPRINTS))
      const sprint = await postStatus(post(CREATE_SPRINT, draft))
      const epic = await postStatus(post(CREATE_EPIC, { title: 'Forged epic', body: '' }))
      expect({ read, sprint, epic }).toStrictEqual({ read: HTTP_OK, sprint: HTTP_FORBIDDEN, epic: HTTP_FORBIDDEN })
      expect(sqlite.prepare("SELECT id FROM sprints WHERE name='Native sprint'").get()).toBeUndefined()
      expect(sqlite.prepare("SELECT id FROM issues WHERE title='Forged epic'").get()).toBeUndefined()
    })
  })
}

describe('native planning HTTP routes', () => {
  afterAll(dispose)
  // oxlint-disable rules/require-vitest-hooks -- This block registers nested suites; all fixture work happens inside tests.
  pageTests()
  formTests()
  authorizationTests()
  // oxlint-enable rules/require-vitest-hooks
})
