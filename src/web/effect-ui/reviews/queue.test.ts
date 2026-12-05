import { Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_OK } from '#contracts/http-status.ts'
import { fixture } from '@/effect-ui/issues/test-fixture.ts'

const projectList = '/issues?workspace=workspace&projectId=project-a'
const queue = '/issues?workspace=workspace&review=in_review'
const fixtureLabel = 'Review fixture'

const reviewFixture = (): ReturnType<typeof fixture> => {
  const database = fixture()
  database.insertIssue({ id: 'fixing-issue', title: `${fixtureLabel} fixing`, number: 2, createdAt: 5 })
  database.insertIssue({
    id: 'changes-issue',
    title: `${fixtureLabel} changes`,
    number: 2,
    projectId: 'project-b',
    createdAt: 6,
  })
  database.insertIssue({ id: 'done-issue', title: `${fixtureLabel} done target`, number: 3, createdAt: 7 })
  database.insertIssue({ id: 'ordinary-issue', title: `${fixtureLabel} ordinary`, number: 4, createdAt: 8 })
  database.sqlite.exec(`
    UPDATE attachments SET review_status = 'fixing' WHERE id = 'file-a';
    UPDATE issues SET title = '${fixtureLabel} assigned' WHERE id = 'issue-a';
    UPDATE issues SET title = '${fixtureLabel} unassigned' WHERE id = 'issue-b';
    UPDATE issues SET title = '${fixtureLabel} hidden' WHERE id = 'hidden-issue';
    UPDATE issues SET title = '${fixtureLabel} other workspace' WHERE id = 'other-issue';
    UPDATE issues_fts SET title = (SELECT title FROM issues WHERE id = issue_id);
    WITH targets(issueId, workspaceId, status, label) AS (VALUES
      ('issue-a', 'workspace-a', 'in_review', 'Review this'),
      ('issue-b', 'workspace-a', 'in_review', 'Second project target'),
      ('hidden-issue', 'workspace-a', 'in_review', 'Not visible'),
      ('other-issue', 'workspace-b', 'in_review', 'Other workspace target'),
      ('fixing-issue', 'workspace-a', 'fixing', 'Fix this'),
      ('changes-issue', 'workspace-a', 'changes_requested', 'Changes needed'),
      ('done-issue', 'workspace-a', 'done', 'Finished work'))
    INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at,review_status)
    SELECT 'target-' || issueId,workspaceId,'url','',label,'text/uri-list',0,'https://example.test/' || issueId,'issue',issueId,'user-a',2,status FROM targets;
  `)
  return database
}

const titles = (html: string): (string | undefined)[] =>
  Array.from(
    html.matchAll(/<a\b[^>]* href="\/projects\/[^/]+\/issues\/[^"#]+"[^>]*>(?<title>[^<]+)<\/a>/gu),
    ({ groups }) => groups?.title,
  )

const linkedPath = (html: string, label: string): string => {
  const links = html.matchAll(/<a\b[^>]* href="(?<href>[^"]+)"[^>]*>(?<text>[^<]+)<\/a>/gu)
  const href = [...links].find(({ groups }) => groups?.text === label)?.groups?.href
  assert(Predicate.isNotNullish(href), `Missing review link: ${label}`)
  return href.replaceAll('&amp;', '&')
}

const read = async (response: Promise<Response>): Promise<string> => {
  const result = await response
  expect(result.status).toBe(HTTP_OK)
  return result.text()
}

describe('native workspace review queue', () => {
  test('opens workspace review from a project without including ungranted or other-workspace issues', async () => {
    const { request, sqlite } = reviewFixture()
    const project = await read(request(projectList))
    expect(project).toContain('表示範囲: A · Project A')
    const allPath = linkedPath(project, '全プロジェクトのレビュー')
    expect(allPath).toBe(`${queue}&view=list`)
    const all = await read(request(allPath))
    expect({
      workspaceScope: all.includes('表示範囲: アクセスできる全プロジェクト'),
      issues: titles(all),
    }).toStrictEqual({
      workspaceScope: true,
      issues: [`${fixtureLabel} unassigned`, `${fixtureLabel} assigned`],
    })
    const summary = /<a\b[^>]* aria-label="Review targets: Review this \+1 \(レビュー中\)"[^>]*>/u.exec(all)?.[0]
    expect(summary).toContain(
      'href="/projects/A/issues/1/review-fixture-assigned?workspace=workspace&amp;tab=review-targets#review-targets"',
    )

    sqlite.exec("DELETE FROM group_project_grants WHERE group_id = 'group-a' AND project_id = 'project-b'")
    const afterRevocation = await read(request(allPath))
    expect(titles(afterRevocation)).toStrictEqual([`${fixtureLabel} assigned`])
  })

  test('publishes a next-page cursor with workspace, limit, and review status', async () => {
    const { request } = reviewFixture()
    const first = await read(request(`${queue}&limit=1`))
    expect(titles(first)).toStrictEqual([`${fixtureLabel} unassigned`])
    const pagination = /<nav\b[^>]* aria-label="Issue pagination"[^>]*>[\s\S]*?<\/nav>/u.exec(first)?.[0]
    assert(Predicate.isNotNullish(pagination))
    expect({
      nativeGet: /<form\b[^>]* method="get" action="\/issues"/u.test(pagination),
      nextPage: /<button\b[^>]* type="submit"[^>]*>Next page<\/button>/u.test(pagination),
      workspace: pagination.includes('name="workspace" value="workspace"'),
      review: pagination.includes('name="review" value="in_review"'),
      limit: pagination.includes('name="limit" value="1"'),
    }).toStrictEqual({ nativeGet: true, nextPage: true, workspace: true, review: true, limit: true })
    const cursor = /name="cursor" value="(?<cursor>[^"]+)"/u.exec(pagination)?.groups?.cursor
    assert(Predicate.isNotNullish(cursor))
    const second = await read(request(`${queue}&limit=1&cursor=${encodeURIComponent(cursor)}`))
    const fixing = `${queue.replace('in_review', 'fixing')}&limit=1&view=list`
    expect({
      issues: titles(second),
      firstPage: linkedPath(second, 'First page'),
      fixing: linkedPath(second, '修正中'),
      active: /<a\b[^>]* aria-current="page"[^>]*>レビュー中<\/a>/u.test(second),
    }).toStrictEqual({ issues: [`${fixtureLabel} assigned`], firstPage: `${queue}&limit=1`, fixing, active: true })
  })

  test('searches the selected review status using native GET and keeps that search when switching tabs', async () => {
    const { request } = reviewFixture()
    const all = await read(request(queue))
    const form = /<form\b[^>]* data-issue-search[^>]*>[\s\S]*?<\/form>/u.exec(all)?.[0]
    assert(Predicate.isNotNullish(form))
    expect({
      nativeGet: /<form\b[^>]* method="get" action="\/issues"/u.test(form),
      workspace: form.includes('name="workspace" value="workspace"'),
      review: form.includes('name="review" value="in_review"'),
    }).toStrictEqual({ nativeGet: true, workspace: true, review: true })
    const search = new URLSearchParams({ q: fixtureLabel })
    const searched = await read(request(`${queue}&${search}`))
    expect(new Set(titles(searched))).toStrictEqual(new Set([`${fixtureLabel} assigned`, `${fixtureLabel} unassigned`]))
    const active = await read(request(linkedPath(searched, '未完了の対象')))
    expect(new Set(titles(active))).toStrictEqual(
      new Set([
        `${fixtureLabel} assigned`,
        `${fixtureLabel} changes`,
        `${fixtureLabel} fixing`,
        `${fixtureLabel} unassigned`,
      ]),
    )
    const changes = await read(request(linkedPath(active, '要修正')))
    expect({
      issues: titles(changes),
      retainedSearch: /<input\b[^>]* type="search"[^>]* value="Review fixture"/u.test(changes),
    }).toStrictEqual({ issues: [`${fixtureLabel} changes`], retainedSearch: true })

    const projectSearch = await read(request(`${projectList}&review=active&${search}`))
    expect(new Set(titles(projectSearch))).toStrictEqual(
      new Set([`${fixtureLabel} assigned`, `${fixtureLabel} fixing`]),
    )
  })

  test('rejects a completed-target filter instead of converting it to all issues', async () => {
    const { request } = reviewFixture()
    const invalid = await request(`/issues?workspace=workspace&review=done&q=${encodeURIComponent(fixtureLabel)}`)
    expect(invalid.status).toBe(HTTP_BAD_REQUEST)
  })
})
