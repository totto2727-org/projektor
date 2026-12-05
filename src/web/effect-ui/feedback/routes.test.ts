// @vitest-environment jsdom

import { Context, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { afterEach, assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import { feedbackRoutes } from './routes.ts'

const ORIGIN = 'https://front.example'
const TEMPLATE = '<!doctype html><html><head></head><body><div id="app"><!--app-html--></div></body></html>'
const SCOPE = 'workspace=alpha&projectId=p1'
const INDEX = `/feedback?${SCOPE}`
const DETAIL = `/feedback/web?${SCOPE}`
const REVIEW = `/feedback/web/review?${SCOPE}`
const CONVERT = `/feedback/web/convert?${SCOPE}`
const UNTRUSTED_BODY = '<img src=x onerror="alert(1)"> Please improve search'
type FeedbackFixture = Readonly<{
  request: (path: string, init?: RequestInit) => Promise<Response>
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
}>
const cleanup = new Set<() => Promise<void>>()

const fixture = (role: 'owner' | 'viewer' = 'owner'): FeedbackFixture => {
  const { handler, dispose } = HttpRouter.toWebHandler(
    feedbackRoutes((page) => HtmlServer.document(TEMPLATE, page)),
    {
      disableLogger: true,
    },
  )
  const database = createTestDatabase()
  cleanup.add(async () => {
    await dispose()
    database.close()
  })
  const { sqlite, db } = database
  sqlite.exec(`
    CREATE VIRTUAL TABLE issues_fts USING fts5(issue_id UNINDEXED, workspace_id UNINDEXED, title, body);
    INSERT INTO users (id,email,name,created_at) VALUES ('u1','owner@example.test','Member',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w1','Alpha','alpha',1), ('w2','Beta','beta',1);
    INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
      ('p1','w1','Product','PROD','product',1,1), ('p2','w1','Other','OTHER','other',1,1),
      ('p3','w2','Foreign','FOREIGN','foreign',1,1);
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('product-viewers','w1','Product viewers',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('product-viewers','u1','u1',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('product-viewers','p1','viewer');
    INSERT INTO feedback_sources (id,token_hash,workspace_id,project_id,name,description,created_by,created_at) VALUES
      ('web','web-hash','w1','p1','Web widget','Product feedback','u1',1),
      ('internal','internal-hash','w1','p1','Internal tester','Internal feedback','u1',1),
      ('other','other-hash','w1','p2','Other source','Other feedback','u1',1),
      ('foreign','foreign-hash','w2','p3','Private source','Secret feedback','u1',1);
    INSERT INTO feedback (id,source_id,workspace_id,project_id,body,status,app_version,created_at) VALUES
      ('fresh','web','w1','p1','New submission','new','2.0',1),
      ('seen','web','w1','p1','Reviewed before','reviewed','1.0',1),
      ('elsewhere','internal','w1','p1','Elsewhere','new','1.0',1);
  `)
  sqlite.prepare("INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w1','u1',?,1)").run(role)
  sqlite.prepare("UPDATE feedback SET body = ? WHERE id = 'fresh'").run(UNTRUSTED_BODY)
  const environment = testEnvironment(db, 'owner@example.test', { AUTO_JOIN_ROLE: 'none' })
  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    const input = new Request(`${ORIGIN}${path}`, init)
    const services = await runTestEffect(makeRequestServices(input, environment))
    return handler(input, Context.make(RequestServices, services))
  }
  return { request, sqlite }
}

const parseHtml = async (response: Response): Promise<Document> =>
  new DOMParser().parseFromString(await response.text(), 'text/html')

const post = (feedbackId: string, origin: string = ORIGIN): RequestInit => ({
  method: 'POST',
  headers: { Origin: origin },
  body: new URLSearchParams({ feedbackId }),
})

const closeFixtures = async (): Promise<void> => {
  await Promise.all(Array.from(cleanup, async (close) => close()))
  cleanup.clear()
}

describe('feedback native read routes', () => {
  afterEach(closeFixtures)

  test('server-renders only the selected project sources and their summary', async () => {
    const { request } = fixture()
    const response = await request(INDEX)
    const page = await parseHtml(response)
    expect({
      status: response.status,
      cache: response.headers.get('cache-control'),
      title: page.title,
    }).toStrictEqual({
      status: HTTP_OK,
      cache: 'private, no-store',
      title: 'Feedback · Projektor',
    })
    const web = page.querySelector<HTMLAnchorElement>(`a[href="${DETAIL}"]`)
    expect(web?.textContent).toBe('Web widget')
    expect(web?.closest('li')?.textContent).toContain('2 submissions')
    expect(page.querySelector('a[href*="/feedback/other"],a[href*="/feedback/foreign"]')).toBeNull()
  })

  test('filters server-side and renders untrusted submissions as inert text', async () => {
    const { request } = fixture()
    const response = await request(`${DETAIL}&status=new`)
    const page = await parseHtml(response)
    expect({
      status: response.status,
      active: page.querySelector('[aria-current="page"]')?.textContent,
    }).toStrictEqual({
      status: HTTP_OK,
      active: 'New',
    })
    expect(page.querySelector('article')?.textContent).toContain(UNTRUSTED_BODY)
    expect(page.querySelector('article img, script:not([type="application/json"])')).toBeNull()
    expect(page.querySelector('#state')?.textContent).not.toMatch(/Please improve search|~props|web-hash/u)
    expect(page.querySelector(`form[method="post"][action="${REVIEW}"] button[type="submit"]`)?.textContent).toBe(
      'Mark reviewed',
    )
  })

  test('denies foreign workspace, mismatched project, and viewer reads', async () => {
    const { request } = fixture()
    const { request: viewer } = fixture('viewer')
    const responses = await Promise.all([
      request('/feedback/foreign'),
      request('/feedback/web?workspace=alpha&projectId=p2'),
      viewer(DETAIL),
    ])
    expect(responses.map(({ status }) => status)).toStrictEqual([HTTP_NOT_FOUND, HTTP_NOT_FOUND, HTTP_FORBIDDEN])
    const pages = await Promise.all(responses.map(async (response) => parseHtml(response)))
    expect(pages.map(({ title }) => title)).toStrictEqual(
      Array.from({ length: responses.length }, () => 'Feedback request not completed · Projektor'),
    )
  })

  test('validates the status query instead of broadening the selected filter', async () => {
    const { request } = fixture()
    const result = await request(`${DETAIL}&status=broken`)
    expect(result.status).toBe(HTTP_BAD_REQUEST)
    const page = await parseHtml(result)
    expect(page.querySelector('article')).toBeNull()
  })
})

describe('feedback native form commands', () => {
  afterEach(closeFixtures)

  test('reviews via native POST and reads the persisted status after redirect', async () => {
    const { request, sqlite } = fixture()
    const result = await request(REVIEW, post('fresh'))
    expect({ status: result.status, location: result.headers.get('location') }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      location: DETAIL,
    })
    const reviewed = await request(`${DETAIL}&status=reviewed`)
    const page = await parseHtml(reviewed)
    expect(page.querySelector('main')?.textContent).toContain(UNTRUSTED_BODY)
    expect(sqlite.prepare("SELECT status FROM feedback WHERE id='fresh'").get()).toMatchObject({ status: 'reviewed' })
  })

  test('blocks cross-origin and sibling-source forms without changing either row', async () => {
    const { request, sqlite } = fixture()
    const [crossOrigin, siblingSource] = await Promise.all([
      request(REVIEW, post('fresh', 'https://other.example')),
      request(REVIEW, post('elsewhere')),
    ])
    expect([crossOrigin.status, siblingSource.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_NOT_FOUND])
    const rows = sqlite.prepare("SELECT id, status FROM feedback WHERE id IN ('elsewhere', 'fresh') ORDER BY id").all()
    expect(rows).toMatchObject([
      { id: 'elsewhere', status: 'new' },
      { id: 'fresh', status: 'new' },
    ])
  })

  test('rejects oversized form bodies before applying a valid feedback ID', async () => {
    const { request, sqlite } = fixture()
    const largeFieldBytes = 4096
    const result = await request(REVIEW, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({ feedbackId: 'fresh', extra: 'x'.repeat(largeFieldBytes) }),
    })
    expect(result.status).toBe(HTTP_BAD_REQUEST)
    expect(sqlite.prepare("SELECT status FROM feedback WHERE id='fresh'").get()).toMatchObject({ status: 'new' })
  })

  test('converts into a real scoped issue and refuses to convert the same submission twice', async () => {
    const { request, sqlite } = fixture()
    const result = await request(CONVERT, post('fresh'))
    const row = sqlite.prepare("SELECT status, linked_issue_id FROM feedback WHERE id = 'fresh'").get()
    const issueId = row?.linked_issue_id
    assert(Predicate.isString(issueId))
    expect({ response: result.status, location: result.headers.get('location'), status: row?.status }).toStrictEqual({
      response: HTTP_SEE_OTHER,
      location: `/issues/view?id=${issueId}&workspace=alpha`,
      status: 'actioned',
    })
    expect(
      sqlite.prepare('SELECT project_id, workspace_id, title FROM issues WHERE id = ?').get(issueId),
    ).toMatchObject({
      project_id: 'p1',
      workspace_id: 'w1',
      title: UNTRUSTED_BODY,
    })
    const duplicate = await request(CONVERT, post('fresh'))
    expect(duplicate.status).toBe(HTTP_CONFLICT)
  })
})
