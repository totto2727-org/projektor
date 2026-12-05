import { Context } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { assert, describe, expect, onTestFinished, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { MAX_ISSUE_BODY_LENGTH } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { dateEpochStart } from '@/features/planning/helpers.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { featureDatabase, planningIds } from '@/test/feature-fixture.ts'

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
const SECOND_SPRINT_ISSUE = '00000000-0000-4000-8000-000000000007'
const EPIC_TYPE = '00000000-0000-4000-8000-000000000005'
const TASK_TYPE = '00000000-0000-4000-8000-000000000006'
const scope = { workspaceSlug: 'alpha', projectId: planningIds.project }
const draft = { name: ' Native sprint ', goal: ' Sprint goal ', start: '2026-10-04', end: '2026-10-11' }
const template = '<!doctype html><html><head></head><body><div id="app"><!--app-html--></div></body></html>'

interface PlanningFixture {
  sqlite: ReturnType<typeof featureDatabase>['sqlite']
  request: (path: string, init?: RequestInit) => Promise<Response>
  get: (path: string, extras?: Record<string, string>) => Promise<Response>
  post: (path: string, values: Record<string, string>, origin?: string) => Promise<Response>
}

const fixture = (): PlanningFixture => {
  const { handler, dispose } = HttpRouter.toWebHandler(planningRoutes((page) => HtmlServer.document(template, page)))
  const { db, sqlite } = featureDatabase()
  onTestFinished(dispose)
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

const postStatus = async (request: Promise<Response>): Promise<number> => {
  const response = await request
  return response.status
}

describe('native planning pages with migrated Core storage', () => {
  test('offers the visible project picker and never includes foreign projects', async () => {
    const { request } = fixture()
    const picker = await request(SPRINTS)
    expect(picker.status).toBe(HTTP_OK)
    const html = await picker.text()
    expect(html).toContain(`href="${planningHref(SPRINTS, scope).replaceAll('&', '&amp;')}"`)
    expect(html).toMatch(/>Planning · Alpha<\/a>/u)
    expect(html).not.toContain('Foreign')
  })

  test('renders scoped sprint and issue navigation with native forms and no client props', async () => {
    const { get } = fixture()
    const result = await get(SPRINTS, { sprintId: planningIds.source, status: 'planned' })
    expect({
      status: result.status,
      cache: result.headers.get('cache-control'),
    }).toStrictEqual({ status: HTTP_OK, cache: 'private, no-store' })
    const html = await result.text()
    const moveForm = /<form\b[^>]* action="\/sprints\/move-issues[^"\s]*"[^>]*>[\s\S]*?<\/form>/u.exec(html)?.[0]
    assert(isNonEmptyText(moveForm))
    const state = /<script\b[^>]* id="state"[^>]*>[\s\S]*?<\/script>/u.exec(html)?.[0]
    expect({
      title: /<title\b[^>]*>Sprints · Planning · Projektor<\/title>/u.test(html),
      scopedEpics: html.includes(`href="${planningHref(EPICS, scope).replaceAll('&', '&amp;')}"`),
      sendsClientProps: state?.includes('"~props"'),
      selectedIssue: /<input\b[^>]* name="issueIds"[^>]* value="(?<id>[^"]+)"/u.exec(moveForm)?.groups?.id,
      missingStatus: moveForm.includes('No status'),
      nextPage: html.includes('Next issue page'),
    }).toStrictEqual({
      title: true,
      scopedEpics: true,
      sendsClientProps: false,
      selectedIssue: SPRINT_ISSUE,
      missingStatus: true,
      nextPage: false,
    })
    expect(html).toContain('Scoped task')
    expect(html).not.toContain('Private sprint')
  })

  test('renders Core flow metrics and heatmap with the selected native GET filters', async () => {
    const { get, sqlite } = fixture()
    const day = '2026-10-04'
    sqlite
      .prepare("UPDATE issues SET status_category = 'done', done_at = ? WHERE id = ?")
      .run(dateEpochStart(day), SPRINT_ISSUE)
    const result = await get(METRICS, { since: day, until: day, granularity: 'day', prefix: 'src' })
    expect(result.status).toBe(HTTP_OK)
    const html = await result.text()
    expect(html).toMatch(/<title\b[^>]*>Metrics · Planning · Projektor<\/title>/u)
    expect(html).toMatch(/<input\b[^>]* name="since"[^>]* value="2026-10-04"/u)
    expect(html).toMatch(
      /<caption\b[^>]*>Throughput<\/caption><thead>.*?<\/thead><tbody><tr\b[^>]*><th\b[^>]*>2026-10-04<\/th><td\b[^>]*>1<\/td>/u,
    )
    expect(html).toContain('0 distinct issues in this view.')
  })

  test('rejects invalid metrics windows without returning project data', async () => {
    const { get } = fixture()
    const result = await get(METRICS, { since: '2026-11-05', until: '2026-10-04' })
    expect(result.status).toBe(HTTP_BAD_REQUEST)
    await expect(result.text()).resolves.not.toMatch(/<table[\s>]/u)
  })
})

describe('native planning forms with migrated Core storage', () => {
  test('creates, edits, and completes a sprint through native forms with post/redirect/get', async () => {
    const { get, post, request, sqlite } = fixture()
    const result = await post(CREATE_SPRINT, draft)
    const location = result.headers.get('location')
    assert(isNonEmptyText(location))
    const sprintId = new URL(location, ORIGIN).searchParams.get('sprintId')
    assert(isNonEmptyText(sprintId))
    const created = await request(location)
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
      edit: edited.status,
      complete: completed.status,
    }).toStrictEqual({ create: SEE_OTHER, edit: SEE_OTHER, complete: SEE_OTHER })
    await expect(created.text()).resolves.toMatch(/<h2\b[^>]*>Native sprint<\/h2>/u)
    const page = await get(SPRINTS, { status: 'completed' })
    const html = await page.text()
    expect(html).toContain('Changed sprint')
    expect(html).not.toContain('Current sprint')
    expect(
      sqlite
        .prepare('SELECT goal IS NULL AND start_date IS NULL AND end_date IS NULL AS cleared FROM sprints WHERE id=?')
        .get(sprintId)?.cleared,
    ).toBe(1)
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

  test('accepts repeated native issue fields and moves all distinct issues', async () => {
    const { request, sqlite } = fixture()
    sqlite
      .prepare(`INSERT INTO issues (id, workspace_id, project_id, number, title, created_by_id, created_at, updated_at, sprint_id, type_id)
          VALUES (?, 'w1', ?, 2, 'Second scoped task', 'u1', 1, 1, ?, ?)`)
      .run(SECOND_SPRINT_ISSUE, scope.projectId, planningIds.source, TASK_TYPE)
    const body = new URLSearchParams({ ...scope, sprintId: planningIds.source, targetId: planningIds.target })
    body.append('issueIds', SPRINT_ISSUE)
    body.append('issueIds', SECOND_SPRINT_ISSUE)
    body.append('issueIds', SPRINT_ISSUE)

    const response = await request(MOVE_SPRINT_ISSUES, { method: 'POST', headers: { Origin: ORIGIN }, body })

    expect(response.status).toBe(SEE_OTHER)
    expect(
      sqlite
        .prepare('SELECT id FROM issues WHERE sprint_id = ? ORDER BY id')
        .all(planningIds.target)
        .map(({ id }) => id),
    ).toStrictEqual([SPRINT_ISSUE, SECOND_SPRINT_ISSUE])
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
    const page = await get(EPICS)
    const filtered = await get(EPICS, { priority: 'urgent' })
    const html = await page.text()
    const table = /<table\b[^>]*>[\s\S]*?<\/table>/u.exec(html)?.[0]
    expect(table).toContain('Native epic')
    expect(table).not.toContain('Scoped task')
    await expect(filtered.text()).resolves.toContain('No epics match')
  })
})

describe('native planning authorization with migrated Core storage', () => {
  test('rejects wrong media types and oversized bodies before applying valid form values', async () => {
    const { request, sqlite } = fixture()
    const form = new URLSearchParams({ ...scope, ...draft })
    const wrongMedia = await request(CREATE_SPRINT, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: form.toString(),
    })
    const excessivelyEncoded = new URLSearchParams(form)
    excessivelyEncoded.set('ignored', '😀'.repeat(MAX_ISSUE_BODY_LENGTH))
    excessivelyEncoded.append('ignored', '😀'.repeat(MAX_ISSUE_BODY_LENGTH))
    const oversized = await request(CREATE_SPRINT, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: excessivelyEncoded,
    })

    expect(wrongMedia.status).toBe(HTTP_BAD_REQUEST)
    expect(oversized.status).toBe(HTTP_BAD_REQUEST)
    expect(sqlite.prepare("SELECT id FROM sprints WHERE name = 'Native sprint'").get()).toBeUndefined()
  })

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
