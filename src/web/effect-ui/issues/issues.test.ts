// @vitest-environment jsdom

import { Context, Iterable, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { assert, describe, expect, onTestFinished, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { issueDataFixture } from '@/features/issues/test/data-fixture.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'

import {
  ADD_COMMENT_PATH,
  CREATE_ISSUE_PATH,
  HTTP_SEE_OTHER,
  UPDATE_ASSIGNEE_PATH,
  UPDATE_STATUS_PATH,
} from './contract.ts'
import { issueRoutes } from './routes.ts'

const origin = 'https://projektor.example'
const detailPath = '/projects/A/issues/1/original-issue?workspace=workspace'
const template = '<!doctype html><html><head><meta charset="utf-8"></head><body><!--app-html--></body></html>'
type Fixture = ReturnType<typeof issueDataFixture> & {
  request: (path: string, options?: RequestInit) => Promise<Response>
}
const fixture = (): Fixture => {
  const database = issueDataFixture()
  onTestFinished(database.close)
  const { dispose, handler } = HttpRouter.toWebHandler(
    issueRoutes((page) => HtmlServer.document(template, page)),
    {
      disableLogger: true,
    },
  )
  onTestFinished(dispose)
  const request = async (path: string, options?: RequestInit): Promise<Response> => {
    const nativeRequest = new Request(new URL(path, origin), options)
    const services = await runTestEffect(makeRequestServices(nativeRequest, database.env))
    const context = Context.make(RequestServices, services)
    return handler(nativeRequest, context)
  }
  return { ...database, request }
}
const parse = async (response: Response): Promise<Document> =>
  new DOMParser().parseFromString(await response.text(), 'text/html')
const submit = (body: URLSearchParams, requestOrigin = origin): RequestInit => ({
  method: 'POST',
  body,
  headers: { origin: requestOrigin },
})
const formSubmission = (page: Document, action: string, fields: Readonly<Record<string, string>>): RequestInit => {
  const form = page.querySelector(`form[action="${action}"]`)
  assert(form instanceof HTMLFormElement)
  expect(form.method).toBe('post')
  expect(form.querySelector('button[type="submit"]')).not.toBeNull()
  const body = new URLSearchParams()
  Iterable.forEach(new FormData(form), ([name, value]) => {
    if (Predicate.isString(value)) {
      body.append(name, value)
    }
  })
  Iterable.forEach(Object.entries(fields), ([name, value]) => {
    body.set(name, value)
  })
  return submit(body)
}
const CASE_STATUS = '0123456789abcdef0123456789abcdef'
const CASE_ASSIGNEE = '12345678-1234-4123-a123-123456789abc'

describe('native authenticated issue reads', () => {
  test('offers a workspace selection, then shows paginated Core-authorized issues with scoped links', async () => {
    const { request } = fixture()
    const selection = await parse(await request('/issues'))
    const response = await request('/issues?workspace=workspace&limit=1')
    const first = await parse(response)
    const next = first.querySelector('nav[aria-label="Issue pages"] a')?.getAttribute('href')
    assert(Predicate.isString(next))
    const second = await parse(await request(next))
    const foreign = await request('/issues?workspace=foreign')
    const hidden = await request('/issues?workspace=workspace&project=hidden-project')
    expect({
      listing: response.status,
      cache: response.headers.get('cache-control'),
      foreign: foreign.status,
      hidden: hidden.status,
      chooseWorkspace: selection.querySelector('main')?.textContent.includes('Choose a workspace'),
      other: selection.querySelector('a[href="/issues?workspace=other"]')?.textContent,
    }).toMatchObject({
      listing: HTTP_OK,
      cache: 'private, no-store',
      foreign: HTTP_FORBIDDEN,
      hidden: HTTP_NOT_FOUND,
      chooseWorkspace: true,
      other: 'Other',
    })
    expect({
      next: next.startsWith('/issues?workspace=workspace&limit=1&cursor='),
      firstTitle: first.querySelector('main tbody')?.textContent.includes('Second project issue'),
      secondLink: second.querySelector('main tbody a')?.getAttribute('href'),
    }).toMatchObject({
      next: true,
      firstTitle: true,
      secondLink: detailPath,
    })
    expect(second.querySelector('main')?.textContent).not.toContain('Hidden secret')
  })

  test('walks every assigned page across memberships and prioritizes old review work without listing closed issues', async () => {
    const { request, insertIssue, sqlite } = fixture()
    sqlite.exec(`
      INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default) VALUES
        ('review','workspace-a','in_review','In Review','in_progress',2,0),
        ('other-todo','workspace-b','todo','Todo','todo',0,1);
      UPDATE issues SET status_id = 'other-todo' WHERE id = 'other-issue';
    `)
    insertIssue({
      id: 'review-issue',
      number: 500,
      title: 'Review before newer work',
      assigneeId: 'user-a',
      statusId: 'review',
      createdAt: 0,
    })
    Iterable.forEach(Iterable.range(1, 101), (index) => {
      insertIssue({
        id: `todo-${index}`,
        number: index + 10,
        title: `Todo number ${index}`,
        assigneeId: 'user-a',
        createdAt: 10,
      })
    })
    insertIssue({ id: 'closed', number: 501, title: 'Closed assigned issue', assigneeId: 'user-a', statusId: 'done' })
    const page = await parse(await request('/my-issues?workspace=other&assignee=somebody-else'))
    expect({
      heading: page.querySelector('h1')?.textContent,
      firstIssue: page.querySelector('tbody tr:first-child a')?.textContent,
      tables: page.querySelectorAll('table').length,
      issues: page.querySelectorAll('tbody tr').length,
      other: page.querySelector('a[href="/projects/O/issues/1/other-membership-issue?workspace=other"]')?.textContent,
    }).toMatchObject({
      heading: 'My Issues',
      firstIssue: 'Review before newer work',
      tables: 1,
      issues: 104,
      other: 'Other membership issue',
    })
    expect(page.querySelector('tbody')?.textContent).not.toContain('Closed assigned issue')
  })
})

describe('native authenticated issue detail', () => {
  test('supports both existing detail URLs, sanitizes Markdown, and preserves authorized archived reads', async () => {
    const { request, sqlite } = fixture()
    const detail = await parse(await request(detailPath))
    const fallback = await request('/issues/view?workspace=workspace&id=issue-a')
    const invalid = await request('/projects/A/issues/thing/original-issue?workspace=workspace')
    const hidden = await request('/projects/H/issues/1/hidden-secret?workspace=workspace')
    sqlite.exec("UPDATE projects SET archived_at = 20 WHERE id = 'project-a'")
    const archived = await request(detailPath)
    const archivedPage = await parse(archived)
    expect({
      heading: detail.querySelector('h1')?.textContent,
      description: detail.querySelector('main strong')?.textContent,
      comments: detail.querySelector('main ol')?.textContent.includes('Existing comment'),
      required: detail.querySelector(`form[action="${ADD_COMMENT_PATH}"] textarea`)?.hasAttribute('required'),
    }).toMatchObject({
      heading: 'Original issue',
      description: 'Original description',
      comments: true,
      required: true,
    })
    expect({
      fallback: fallback.status,
      invalid: invalid.status,
      hidden: hidden.status,
      archived: archived.status,
    }).toStrictEqual({
      fallback: HTTP_OK,
      invalid: HTTP_BAD_REQUEST,
      hidden: HTTP_NOT_FOUND,
      archived: HTTP_OK,
    })
    expect(archivedPage.querySelector('main form')).toBeNull()
  })
})

describe('native authenticated issue writes', () => {
  test('creates, changes status, assigns, unassigns, and adds a comment from native forms through Core', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec(`
      INSERT INTO users (id,email,name,created_at) VALUES ('${CASE_ASSIGNEE}','assignee@example.test','Alice',1);
      INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace-a','${CASE_ASSIGNEE}','member',1);
      INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default) VALUES ('${CASE_STATUS}','workspace-a','triage','Triage','todo',2,0);
    `)
    const list = await parse(await request('/issues?workspace=workspace'))
    const create = await request(
      CREATE_ISSUE_PATH,
      formSubmission(list, CREATE_ISSUE_PATH, {
        projectId: 'project-a',
        title: '  Write <b>review</b>  ',
        body: '**Created description**',
      }),
    )
    const destination = create.headers.get('location')
    assert(Predicate.isString(destination))
    const issue = await parse(await request(destination))
    const status = await request(
      UPDATE_STATUS_PATH,
      formSubmission(issue, UPDATE_STATUS_PATH, { statusId: CASE_STATUS }),
    )
    const assignee = await request(
      UPDATE_ASSIGNEE_PATH,
      formSubmission(issue, UPDATE_ASSIGNEE_PATH, { assigneeId: CASE_ASSIGNEE }),
    )
    const afterAssignment = await parse(await request(destination))
    const comment = await request(
      ADD_COMMENT_PATH,
      formSubmission(issue, ADD_COMMENT_PATH, { body: '**Native comment**' }),
    )
    const unassign = await request(
      UPDATE_ASSIGNEE_PATH,
      formSubmission(afterAssignment, UPDATE_ASSIGNEE_PATH, { assigneeId: '' }),
    )
    const saved = await parse(await request(destination))
    expect([create.status, status.status, assignee.status, comment.status, unassign.status]).toStrictEqual(
      Array.from({ length: 5 }, () => HTTP_SEE_OTHER),
    )
    expect({
      destination: /^\/projects\/A\/issues\/\d+\/write-b-review-b\?workspace=workspace$/u.test(destination),
      heading: issue.querySelector('h1')?.textContent,
      description: issue.querySelector('main strong')?.textContent,
    }).toMatchObject({
      destination: true,
      heading: 'Write <b>review</b>',
      description: 'Created description',
    })
    expect(issue.querySelector('h1 b')).toBeNull()
    expect(afterAssignment.querySelector('main dl')?.textContent).toContain('Alice')
    expect({
      status: saved.querySelector('main dl dd:first-of-type')?.textContent,
      assignee: saved.querySelector('main dl dd:last-of-type')?.textContent,
      comment: saved.querySelector('main ol strong')?.textContent,
    }).toMatchObject({ status: 'Triage', assignee: 'Unassigned', comment: 'Native comment' })
  })

  test('denies cross-origin, wrong-project, revoked-grant, and invalid form submissions without writes', async () => {
    const { request, sqlite } = fixture()
    const comment = new URLSearchParams({
      workspaceSlug: 'workspace',
      projectId: 'project-a',
      issueId: 'issue-a',
      body: 'Forbidden comment',
    })
    const crossOrigin = await request(ADD_COMMENT_PATH, submit(comment, 'https://elsewhere.example'))
    const crossProject = new URLSearchParams(comment)
    crossProject.set('issueId', 'issue-b')
    const wrongProject = await request(ADD_COMMENT_PATH, submit(crossProject))
    const invalid = new URLSearchParams(comment)
    invalid.set('body', '   ')
    const blankComment = await request(ADD_COMMENT_PATH, submit(invalid))
    sqlite.exec("DELETE FROM group_project_grants WHERE group_id = 'group-a' AND project_id = 'project-a'")
    const revoked = await request(ADD_COMMENT_PATH, submit(comment))
    expect([crossOrigin.status, wrongProject.status, blankComment.status, revoked.status]).toStrictEqual([
      HTTP_FORBIDDEN,
      HTTP_NOT_FOUND,
      HTTP_BAD_REQUEST,
      HTTP_NOT_FOUND,
    ])
    const comments = sqlite.prepare('SELECT body FROM issue_comments ORDER BY id').all()
    expect(comments.map(({ body }) => body)).toStrictEqual(['Existing comment'])
  })
})
