// @vitest-environment jsdom

import { Iterable, Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_OK } from '#contracts/http-status.ts'
import { fixture, parse } from '@/effect-ui/issues/test-fixture.ts'

const projectList = '/issues?workspace=workspace&projectId=project-a'
const queue = '/issues?workspace=workspace&review=in_review'
const reviewNavigation = 'nav[aria-label="レビューステータスで課題を絞り込む"]'
const pagination = 'nav[aria-label="Issue pagination"]'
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

const titles = (document: Document): (string | null)[] =>
  Array.from(document.querySelectorAll('tbody tr td:nth-child(2) > a:first-child'), (link) => link.textContent)

const labelledLink = (document: Document, label: string): HTMLAnchorElement => {
  const link = [...document.querySelectorAll('a')].find((entry) => entry.textContent === label)
  assert(link instanceof HTMLAnchorElement)
  return link
}

const href = (link: HTMLAnchorElement): string => {
  const path = link.getAttribute('href')
  assert(Predicate.isNotNullish(path))
  return path
}

const formPath = (form: HTMLFormElement, fields: Readonly<Record<string, string>> = {}): string => {
  const action = form.getAttribute('action')
  assert(Predicate.isNotNullish(action))
  expect(form.method).toBe('get')
  const params = new URLSearchParams()
  Iterable.forEach(new FormData(form), ([name, value]) => {
    if (Predicate.isString(value)) {
      params.append(name, value)
    }
  })
  Iterable.forEach(Object.entries(fields), ([name, value]) => {
    params.set(name, value)
  })
  return `${action}?${params}`
}

describe('native workspace review queue', () => {
  test('opens workspace review from a project without including ungranted or other-workspace issues', async () => {
    const { request, sqlite } = reviewFixture()
    const project = await parse(await request(projectList))
    expect(project.body.textContent).toContain('表示範囲: A · Project A')
    const allPath = href(labelledLink(project, '全プロジェクトのレビュー'))
    expect(allPath).toBe(`${queue}&view=list`)
    const response = await request(allPath)
    expect(response.status).toBe(HTTP_OK)
    const all = await parse(response)
    const summary = all.querySelector('a[aria-label="Review targets: Review this +1 (レビュー中)"]')
    assert(summary instanceof HTMLAnchorElement)
    expect({
      scope: all.querySelector('main p')?.textContent,
      titles: titles(all),
      focused: href(summary),
    }).toStrictEqual({
      scope: '表示範囲: アクセスできる全プロジェクト',
      titles: [`${fixtureLabel} unassigned`, `${fixtureLabel} assigned`],
      focused: '/projects/A/issues/1/review-fixture-assigned?workspace=workspace&tab=review-targets#review-targets',
    })

    sqlite.exec("DELETE FROM group_project_grants WHERE group_id = 'group-a' AND project_id = 'project-b'")
    const afterRevocation = await parse(await request(allPath))
    expect(titles(afterRevocation)).toStrictEqual([`${fixtureLabel} assigned`])
  })

  test('submits a native next-page form and carries scope, limit, and review status', async () => {
    const { request } = reviewFixture()
    const first = await parse(await request(`${queue}&limit=1`))
    expect({
      titles: titles(first),
      next: first.querySelector(`${pagination} button[type="submit"]`)?.textContent,
    }).toStrictEqual({
      titles: [`${fixtureLabel} unassigned`],
      next: 'Next page',
    })
    const nextForm = first.querySelector(`${pagination} form`)
    assert(nextForm instanceof HTMLFormElement)
    const nextPath = formPath(nextForm)
    const second = await parse(await request(nextPath))
    expect(titles(second)).toStrictEqual([`${fixtureLabel} assigned`])
    expect(href(labelledLink(second, 'First page'))).toBe(`${queue}&limit=1`)
    const fixing = `${queue.replace('in_review', 'fixing')}&limit=1&view=list`
    expect(href(labelledLink(second, '修正中'))).toBe(fixing)
    expect(second.querySelector(`${reviewNavigation} [aria-current="page"]`)?.textContent).toBe('レビュー中')
  })

  test('searches the selected review status using native GET and keeps that search when switching tabs', async () => {
    const { request } = reviewFixture()
    const all = await parse(await request(queue))
    const form = all.querySelector('form[data-issue-search]')
    assert(form instanceof HTMLFormElement)
    const searchPath = formPath(form, { q: fixtureLabel })
    const searched = await parse(await request(searchPath))
    expect(new Set(titles(searched))).toStrictEqual(new Set([`${fixtureLabel} assigned`, `${fixtureLabel} unassigned`]))
    const activePath = href(labelledLink(searched, '未完了の対象'))
    const active = await parse(await request(activePath))
    expect(new Set(titles(active))).toStrictEqual(
      new Set([
        `${fixtureLabel} assigned`,
        `${fixtureLabel} changes`,
        `${fixtureLabel} fixing`,
        `${fixtureLabel} unassigned`,
      ]),
    )
    const changesPath = href(labelledLink(active, '要修正'))
    const changes = await parse(await request(changesPath))
    expect(titles(changes)).toStrictEqual([`${fixtureLabel} changes`])
    expect(changes.querySelector('input[type="search"]')?.getAttribute('value')).toBe(fixtureLabel)

    const projectSearch = await parse(
      await request(`${projectList}&review=active&q=${encodeURIComponent(fixtureLabel)}`),
    )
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
