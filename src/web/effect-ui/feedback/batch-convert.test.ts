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
import { ORIGIN, SCOPE, UNTRUSTED_BODY, closeFixtures, fixture } from './test-fixture.ts'

const ACTION = `/feedback/web/convert-selected?${SCOPE}`

const post = (ids: Readonly<string[]>, origin = ORIGIN): RequestInit => ({
  method: 'POST',
  headers: { Origin: origin },
  body: new URLSearchParams(ids.map((id) => ['feedbackIds', id])),
})

describe('feedback batch conversion through native forms', () => {
  afterEach(closeFixtures)

  test('converts both selected submissions and redirects to the one canonical issue', async () => {
    const { request, sqlite, batchCalls } = fixture()
    const response = await request(ACTION, post(['fresh', 'seen']))
    const location = response.headers.get('location')
    assert(Predicate.isString(location))
    const issueResponse = await request(location)
    expect({
      status: response.status,
      location,
      batchCalls,
      issueStatus: issueResponse.status,
    }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      location: '/projects/product/issues/1/2-feedback-items?workspace=alpha',
      batchCalls: ['webBulkConvertFeedback'],
      issueStatus: HTTP_OK,
    })
    await expect(issueResponse.text()).resolves.toMatch(/<h1\b[^>]*>2 feedback items<\/h1>/u)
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
    await expect(response.text()).resolves.not.toContain('private feedback link failure')
    expect(submissions.all()).toStrictEqual(before)
    expect({
      issues: sqlite.prepare('SELECT id FROM issues').all(),
      index: sqlite.prepare('SELECT issue_id FROM issues_fts').all(),
      activity: sqlite.prepare("SELECT id FROM activity WHERE entity_type = 'issue'").all(),
    }).toStrictEqual({ issues: [], index: [], activity: [] })
  })
})
