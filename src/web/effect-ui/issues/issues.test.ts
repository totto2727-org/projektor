import { Iterable, Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import {
  ADD_COMMENT_PATH,
  CREATE_ISSUE_PATH,
  HTTP_SEE_OTHER,
  UPDATE_ASSIGNEE_PATH,
  UPDATE_PRIORITY_PATH,
  UPDATE_STATUS_PATH,
} from './contract.ts'
import {
  detailPath,
  fixture,
  formMarkup,
  formPost,
  issueIdentity,
  sectionMarkup,
  submit,
  readPage,
} from './test-fixture.ts'
import type { Fixture } from './test-fixture.ts'

const CASE_STATUS = '0123456789abcdef0123456789abcdef'
const CASE_ASSIGNEE = '12345678-1234-4123-a123-123456789abc'
const BACKLOG_STATUS = '1123456789abcdef0123456789abcdef'
const REVIEW_STATUS = '2123456789abcdef0123456789abcdef'
const projectBoard = '/issues?workspace=workspace&view=board&project=project-a'
const projectBacklog = '/issues?workspace=workspace&view=backlog&project=project-a'

const column = (html: string, status: string): string => sectionMarkup(html, `aria-label="${status} column"`)
const firstCardTitle = (markup: string): string | undefined =>
  /<li\b[^>]*>.*?<a\b[^>]*>(?<value>[^<]+)<\/a>/su.exec(markup)?.groups?.value
const tableBody = (html: string): string => {
  const markup = /<tbody\b[^>]*>.*?<\/tbody>/su.exec(html)?.[0]
  assert(Predicate.isString(markup))
  return markup
}
const firstBacklogTitle = (html: string): string | undefined =>
  /<th\b[^>]*>.*?<a\b[^>]*>(?<value>[^<]+)<\/a>/su.exec(tableBody(html))?.groups?.value
const selectedPriority = (html: string): string | undefined =>
  /<select\b[^>]* name="priority"[^>]*>.*?<option value="(?<value>[^"]+)" selected>/su.exec(tableBody(html))?.groups
    ?.value
const issueMetadata = (html: string, term: string): string | undefined =>
  new RegExp(`<dt>${RegExp.escape(term)}</dt><dd[^>]*>(?<value>[^<]*)</dd>`, 'u').exec(html)?.groups?.value
const activeIssueView = (html: string): string | undefined =>
  /<nav\b[^>]* aria-label="Issue views"[^>]*>.*?<a\b[^>]* aria-current="page"[^>]*>(?<view>[^<]*)<\/a>.*?<\/nav>/su.exec(
    html,
  )?.groups?.view

const seedWorkflow = ({ sqlite, insertIssue }: Fixture): void => {
  sqlite.exec(`
    INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default) VALUES
      ('${BACKLOG_STATUS}','workspace-a','backlog','Backlog','todo',2,0),
      ('${REVIEW_STATUS}','workspace-a','in_review','In Review','in_progress',3,0),
      ('cancelled','workspace-a','cancelled','Cancelled','cancelled',4,0);
    UPDATE issues SET status_id = 'cancelled', status_category = 'cancelled' WHERE id = 'issue-b';
  `)
  insertIssue({
    id: 'old-backlog',
    number: 2,
    title: 'Old urgent backlog work',
    statusId: BACKLOG_STATUS,
    priority: 'urgent',
    createdAt: 2,
  })
  insertIssue({
    id: 'new-backlog',
    number: 3,
    title: 'New low backlog work',
    statusId: BACKLOG_STATUS,
    priority: 'low',
    createdAt: 3,
  })
  insertIssue({ id: 'review-work', number: 4, title: 'Earliest review work', statusId: REVIEW_STATUS, createdAt: 0 })
  sqlite.exec("UPDATE issues SET status_category = 'in_progress' WHERE id = 'review-work'")
}

describe('native issue board and backlog reads', () => {
  test('groups complete authorized board results and allows URL-backed backlog ordering', async () => {
    const database = fixture()
    seedWorkflow(database)
    Iterable.forEach(Iterable.range(1, 101), (index) => {
      database.insertIssue({
        id: `board-todo-${index}`,
        title: `More todo ${index}`,
        number: 10 + index,
        createdAt: index + 10,
      })
    })
    const board = await readPage(database.request('/issues?workspace=workspace&view=board&limit=1'))
    const backlog = await readPage(database.request(projectBacklog))
    const prioritized = await readPage(database.request(`${projectBacklog}&sort=priority`))
    const columns = Array.from(
      board.matchAll(/<section\b[^>]* aria-label="(?<name>[^"]+ column)"/gu),
      (match) => match.groups?.name,
    )
    expect(columns).toStrictEqual(['Todo column', 'In Progress column', 'In Review column', 'Done column'])
    expect({
      todoCount: [...column(board, 'Todo').matchAll(/<li\b/gu)].length,
      reviewCard: firstCardTitle(column(board, 'In Review'))?.includes('Earliest review work'),
      boardTab: activeIssueView(board),
      backlogTab: activeIssueView(backlog),
      newest: firstBacklogTitle(backlog),
      urgent: firstBacklogTitle(prioritized),
      backlogRows: [...tableBody(backlog).matchAll(/<tr\b/gu)].length,
    }).toStrictEqual({
      todoCount: 102,
      reviewCard: true,
      boardTab: 'Board',
      backlogTab: 'Backlog',
      newest: 'A-3 New low backlog work',
      urgent: 'A-2 Old urgent backlog work',
      backlogRows: 2,
    })
    expect(board).not.toMatch(/backlog work|Second project issue|Hidden secret/u)
  })
})

describe('native issue board and backlog writes', () => {
  test('moves a board card using its rendered status form and keeps the chosen workspace and project', async () => {
    const database = fixture()
    seedWorkflow(database)
    const board = await readPage(database.request(projectBoard))
    const attempted = formPost(column(board, 'Todo'), UPDATE_STATUS_PATH, {
      identity: {
        ...issueIdentity,
        returnView: 'board',
        returnScope: 'project',
      },
      fields: { statusId: REVIEW_STATUS },
    })
    const rejected = await database.request(UPDATE_STATUS_PATH, {
      ...attempted,
      headers: { origin: 'https://untrusted.example' },
    })
    const untouched = await readPage(database.request(projectBoard))
    const moved = await database.request(UPDATE_STATUS_PATH, attempted)
    const updated = await readPage(database.request(projectBoard))
    expect({
      rejected: rejected.status,
      before: firstCardTitle(column(untouched, 'Todo')),
      status: moved.status,
      location: moved.headers.get('location'),
      after: firstCardTitle(column(updated, 'In Review')),
      sourceCount: [...column(updated, 'Todo').matchAll(/<li\b/gu)].length,
    }).toMatchObject({
      rejected: HTTP_FORBIDDEN,
      before: 'A-1 Original issue',
      status: HTTP_SEE_OTHER,
      location: projectBoard,
      after: 'A-1 Original issue',
      sourceCount: 0,
    })
  })

  test('changes backlog priority using the rendered form and rejects cross-origin or archived writes', async () => {
    const database = fixture()
    seedWorkflow(database)
    const backlog = await readPage(database.request(projectBacklog))
    const request = formPost(tableBody(backlog), UPDATE_PRIORITY_PATH, {
      identity: {
        ...issueIdentity,
        issueId: 'new-backlog',
        returnView: 'backlog',
        returnScope: 'project',
      },
      fields: { priority: 'high' },
    })
    const forbidden = await database.request(UPDATE_PRIORITY_PATH, {
      ...request,
      headers: { origin: 'https://untrusted.example' },
    })
    const untouched = await readPage(database.request(projectBacklog))
    const updated = await database.request(UPDATE_PRIORITY_PATH, request)
    const saved = await readPage(database.request(projectBacklog))
    database.sqlite.exec("UPDATE projects SET archived_at = 20 WHERE id = 'project-a'")
    const archived = await database.request(UPDATE_PRIORITY_PATH, request)
    expect({
      rejected: forbidden.status,
      before: selectedPriority(untouched),
      status: updated.status,
      location: updated.headers.get('location'),
      after: selectedPriority(saved),
      archived: archived.status,
    }).toMatchObject({
      rejected: HTTP_FORBIDDEN,
      before: 'low',
      status: HTTP_SEE_OTHER,
      location: projectBacklog,
      after: 'high',
      archived: HTTP_FORBIDDEN,
    })
  })
})

describe('native authenticated issue reads', () => {
  test('offers a workspace selection, then shows paginated Core-authorized issues with scoped links', async () => {
    const { request } = fixture()
    const selection = await readPage(request('/issues'))
    const response = await request('/issues?workspace=workspace&limit=1')
    const first = await response.text()
    const next = /<nav\b[^>]* aria-label="Issue pages"[^>]*>.*?<a\b[^>]* href="(?<value>[^"]+)"/su
      .exec(first)
      ?.groups?.value.replaceAll('&amp;', '&')
    assert(Predicate.isString(next))
    const second = await readPage(request(next))
    const foreign = await request('/issues?workspace=foreign')
    const hidden = await request('/issues?workspace=workspace&project=hidden-project')
    expect({
      listing: response.status,
      cache: response.headers.get('cache-control'),
      foreign: foreign.status,
      hidden: hidden.status,
      chooseWorkspace: selection.includes('Choose a workspace'),
      other: /<a\b[^>]* href="\/issues\?workspace=other"[^>]*>(?<value>[^<]*)<\/a>/u.exec(selection)?.groups?.value,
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
      firstTitle: tableBody(first).includes('Second project issue'),
      secondLink: /<a\b[^>]* href="(?<value>[^"]+)"/u.exec(tableBody(second))?.groups?.value,
    }).toMatchObject({
      next: true,
      firstTitle: true,
      secondLink: detailPath,
    })
    expect(second).not.toContain('Hidden secret')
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
    const page = await readPage(request('/my-issues?workspace=other&assignee=somebody-else'))
    expect({
      heading: /<h1\b[^>]*>(?<value>[^<]*)<\/h1>/u.exec(page)?.groups?.value,
      firstIssue: /<tr\b[^>]*>.*?<a\b[^>]*>(?<value>[^<]*)<\/a>/su.exec(tableBody(page))?.groups?.value,
      tables: [...page.matchAll(/<table\b/gu)].length,
      issues: [...tableBody(page).matchAll(/<tr\b/gu)].length,
      other: /href="\/projects\/O\/issues\/1\/other-membership-issue\?workspace=other">(?<value>[^<]*)<\/a>/u.exec(page)
        ?.groups?.value,
    }).toMatchObject({
      heading: 'My Issues',
      firstIssue: 'Review before newer work',
      tables: 1,
      issues: 104,
      other: 'Other membership issue',
    })
    expect(tableBody(page)).not.toContain('Closed assigned issue')
  })
})

describe('native authenticated issue detail', () => {
  test('supports both existing detail URLs, sanitizes Markdown, and preserves authorized archived reads', async () => {
    const { request, sqlite } = fixture()
    const detail = await readPage(request(detailPath))
    const fallback = await request('/issues/view?workspace=workspace&id=issue-a')
    const invalid = await request('/projects/A/issues/thing/original-issue?workspace=workspace')
    const hidden = await request('/projects/H/issues/1/hidden-secret?workspace=workspace')
    sqlite.exec("UPDATE projects SET archived_at = 20 WHERE id = 'project-a'")
    const archived = await request(detailPath)
    const archivedPage = await archived.text()
    expect({
      heading: /<h1\b[^>]*>(?<text>[^<]*)<\/h1>/u.exec(detail)?.groups?.text,
      description: detail.includes('<strong>Original description</strong>'),
      comments: sectionMarkup(detail, 'id="issue-comments"').includes('Existing comment'),
      commentRequired: /<textarea\b[^>]* required\b/u.test(formMarkup(detail, ADD_COMMENT_PATH)),
    }).toStrictEqual({
      heading: 'Original issue',
      description: true,
      comments: true,
      commentRequired: true,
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
    expect(/<main\b[^>]*>.*?<\/main>/su.exec(archivedPage)?.[0]).not.toMatch(/<form\b/u)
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
    const list = await readPage(request('/issues?workspace=workspace'))
    const create = await request(
      CREATE_ISSUE_PATH,
      formPost(list, CREATE_ISSUE_PATH, {
        identity: { workspaceSlug: 'workspace' },
        fields: {
          projectId: 'project-a',
          title: '  Write <b>review</b>  ',
          body: '**Created description**',
        },
      }),
    )
    const destination = create.headers.get('location')
    assert(Predicate.isString(destination))
    const issue = await readPage(request(destination))
    const issueId = sqlite.prepare('SELECT id FROM issues WHERE title = ?').get('Write <b>review</b>')?.id
    assert(Predicate.isString(issueId))
    const createdIssue = { ...issueIdentity, issueId }
    const status = await request(
      UPDATE_STATUS_PATH,
      formPost(issue, UPDATE_STATUS_PATH, { identity: createdIssue, fields: { statusId: CASE_STATUS } }),
    )
    const assignee = await request(
      UPDATE_ASSIGNEE_PATH,
      formPost(issue, UPDATE_ASSIGNEE_PATH, { identity: createdIssue, fields: { assigneeId: CASE_ASSIGNEE } }),
    )
    const afterAssignment = await readPage(request(destination))
    const comment = await request(
      ADD_COMMENT_PATH,
      formPost(issue, ADD_COMMENT_PATH, { identity: createdIssue, fields: { body: '**Native comment**' } }),
    )
    const unassign = await request(
      UPDATE_ASSIGNEE_PATH,
      formPost(afterAssignment, UPDATE_ASSIGNEE_PATH, { identity: createdIssue, fields: { assigneeId: '' } }),
    )
    const saved = await readPage(request(destination))
    expect([create.status, status.status, assignee.status, comment.status, unassign.status]).toStrictEqual(
      Array.from({ length: 5 }, () => HTTP_SEE_OTHER),
    )
    expect({
      canonicalLocation: /^\/projects\/A\/issues\/\d+\/write-b-review-b\?workspace=workspace$/u.test(destination),
      heading: /<h1\b[^>]*>(?<text>[^<]*)<\/h1>/u.exec(issue)?.groups?.text,
      renderedDescription: issue.includes('<strong>Created description</strong>'),
      assigned: issueMetadata(afterAssignment, 'Assignee'),
      renderedComment: sectionMarkup(saved, 'id="issue-comments"').includes('<strong>Native comment</strong>'),
      status: issueMetadata(saved, 'Status'),
      assignee: issueMetadata(saved, 'Assignee'),
      project: issueMetadata(saved, 'Project'),
    }).toStrictEqual({
      canonicalLocation: true,
      heading: 'Write &lt;b&gt;review&lt;/b&gt;',
      renderedDescription: true,
      assigned: 'Alice',
      renderedComment: true,
      status: 'Triage',
      assignee: 'Unassigned',
      project: 'Project A',
    })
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
