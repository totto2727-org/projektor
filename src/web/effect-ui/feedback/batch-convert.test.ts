// @vitest-environment jsdom

import { Predicate } from 'effect'
import { afterEach, assert, describe, expect, test } from 'vite-plus/test'

import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_NOT_FOUND,
  HTTP_OK,
} from '#contracts/http-status.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import { ORIGIN, SCOPE, UNTRUSTED_BODY, closeFixtures, fixture, parseHtml } from './test-fixture.ts'

const DETAIL = `/feedback/web?${SCOPE}`
const ACTION = `/feedback/web/convert-selected?${SCOPE}`

const post = (ids: Readonly<string[]>, origin = ORIGIN): RequestInit => ({
  method: 'POST',
  headers: { Origin: origin },
  body: new URLSearchParams(ids.map((id) => ['feedbackIds', id])),
})

const selectRenderedFeedback = (page: Document): { form: HTMLFormElement; body: URLSearchParams } => {
  const form = page.querySelector('form[aria-label="Convert selected to one issue"]')
  assert(form instanceof HTMLFormElement)
  const submit = form.querySelector('button[type="submit"]')
  assert(submit instanceof HTMLButtonElement)
  const fields = [...form.elements]
  fields.forEach((field) => {
    if (field instanceof HTMLInputElement && field.type === 'checkbox') {
      field.checked = true
    }
  })
  const body = new URLSearchParams()
  new FormData(form, submit).forEach((value, name) => {
    assert(Predicate.isString(value))
    body.append(name, value)
  })
  return { form, body }
}

describe('feedback batch conversion through native forms', () => {
  afterEach(closeFixtures)

  test('posts the rendered checkboxes and redirects to the one canonical issue', async () => {
    const { request, sqlite, batchCalls } = fixture()
    const page = await parseHtml(await request(DETAIL))
    const { form, body } = selectRenderedFeedback(page)
    expect(body.getAll('feedbackIds').toSorted((left, right) => left.localeCompare(right))).toStrictEqual([
      'fresh',
      'seen',
    ])
    const target = form.getAttribute('action')
    assert(target === ACTION)
    const response = await request(target, { method: form.method, body, headers: { Origin: ORIGIN } })
    const location = response.headers.get('location')
    assert(Predicate.isString(location))
    const issueResponse = await request(location)
    const issuePage = await parseHtml(issueResponse)
    expect({
      status: response.status,
      location,
      batchCalls,
      issueStatus: issueResponse.status,
      heading: issuePage.querySelector('h1')?.textContent,
    }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      location: '/projects/product/issues/1/2-feedback-items?workspace=alpha',
      batchCalls: ['webBulkConvertFeedback'],
      issueStatus: HTTP_OK,
      heading: '2 feedback items',
    })
    const issues = sqlite.prepare('SELECT id, project_id, title, body FROM issues').all()
    expect(
      issues.map(({ body: content, project_id: project, title }) => {
        assert(Predicate.isString(content))
        return {
          project,
          title,
          includesBoth: [UNTRUSTED_BODY, 'Reviewed before'].every((text) => content.includes(text)),
        }
      }),
    ).toStrictEqual([{ project: 'p1', title: '2 feedback items', includesBoth: true }])
    const rows = sqlite
      .prepare('SELECT id, status, linked_issue_id FROM feedback WHERE linked_issue_id IS NOT NULL ORDER BY id')
      .all()
    expect(rows).toMatchObject([
      { id: 'fresh', status: 'actioned', linked_issue_id: issues[0]?.id },
      { id: 'seen', status: 'actioned', linked_issue_id: issues[0]?.id },
    ])
  })

  test('rejects a stale selection rather than creating a second issue', async () => {
    const { request, sqlite, batchCalls } = fixture()
    const conversion = await request(ACTION, post(['fresh', 'seen']))
    const stale = await request(ACTION, post(['fresh', 'seen']))
    expect({ first: conversion.status, stale: stale.status, batchCalls }).toStrictEqual({
      first: HTTP_SEE_OTHER,
      stale: HTTP_CONFLICT,
      batchCalls: ['webBulkConvertFeedback'],
    })
    expect(sqlite.prepare('SELECT id FROM issues').all()).toHaveLength(1)
  })
})

describe('feedback batch conversion rejection and rollback', () => {
  afterEach(closeFixtures)

  test('rejects invalid selections, forbidden roles and cross-origin requests before mutation', async () => {
    const owner = fixture()
    const viewer = fixture('viewer')
    const responses = await Promise.all([
      owner.request(ACTION, post(['fresh', 'elsewhere'])),
      owner.request(`/feedback/foreign/convert-selected?${SCOPE}`, post(['fresh', 'seen'])),
      owner.request('/feedback/web/convert-selected?workspace=alpha&projectId=p2', post(['fresh', 'seen'])),
      viewer.request(ACTION, post(['fresh', 'seen'])),
      owner.request(ACTION, post(['fresh', 'seen'], 'https://another.example')),
      owner.request(ACTION, post(['fresh', 'fresh'])),
      owner.request(ACTION, post(['fresh'])),
    ])
    expect(responses.map(({ status }) => status)).toStrictEqual([
      HTTP_NOT_FOUND,
      HTTP_NOT_FOUND,
      HTTP_NOT_FOUND,
      HTTP_FORBIDDEN,
      HTTP_FORBIDDEN,
      HTTP_BAD_REQUEST,
      HTTP_BAD_REQUEST,
    ])
    expect([...owner.batchCalls, ...viewer.batchCalls]).toHaveLength(0)
    expect(owner.sqlite.prepare('SELECT id FROM issues').all()).toHaveLength(0)
    expect(viewer.sqlite.prepare('SELECT id FROM issues').all()).toHaveLength(0)
  })

  test('rolls back every selected submission and the new issue when Core cannot link one submission', async () => {
    const { request, sqlite, batchCalls } = fixture()
    const submissions = sqlite.prepare('SELECT id, status, linked_issue_id FROM feedback ORDER BY id')
    const before = submissions.all()
    sqlite.exec(`CREATE TRIGGER reject_feedback_link BEFORE UPDATE OF linked_issue_id ON feedback
      WHEN OLD.id = 'seen' BEGIN SELECT RAISE(ABORT, 'private feedback link failure'); END;`)
    const response = await request(ACTION, post(['fresh', 'seen']))
    expect({ status: response.status, hasRedirect: response.headers.has('location'), batchCalls }).toStrictEqual({
      status: HTTP_INTERNAL_SERVER_ERROR,
      hasRedirect: false,
      batchCalls: ['webBulkConvertFeedback'],
    })
    const page = await parseHtml(response)
    expect(page.querySelector('main')?.textContent).not.toContain('private feedback link failure')
    expect(submissions.all()).toStrictEqual(before)
    expect({
      issues: sqlite.prepare('SELECT id FROM issues').all(),
      index: sqlite.prepare('SELECT issue_id FROM issues_fts').all(),
      activity: sqlite.prepare("SELECT id FROM activity WHERE entity_type = 'issue'").all(),
    }).toStrictEqual({ issues: [], index: [], activity: [] })
  })
})
