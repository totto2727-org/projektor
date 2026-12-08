import { afterEach, describe, expect, test } from '@effect/vitest'

import { MAX_BULK_FEEDBACK_COUNT } from '#contracts/feedback-limits.ts'
import {
  HTTP_BAD_GATEWAY,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_OK,
} from '#contracts/http-status.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import { ORIGIN, SCOPE, closeFixtures, fixture } from './test-fixture.ts'

const ACTION = `/feedback/web/review-selected?${SCOPE}`
const DETAIL_NEW = `/feedback/web?${SCOPE}&status=new`

const post = (ids: string[], origin = ORIGIN): RequestInit => {
  const body = new URLSearchParams({ status: 'new' })
  ids.forEach((id) => {
    body.append('feedbackIds', id)
  })
  return { body, method: 'POST', headers: { Origin: origin } }
}

const addFeedback = (sqlite: ReturnType<typeof fixture>['sqlite']): void => {
  sqlite.exec(`INSERT INTO feedback (id,source_id,workspace_id,project_id,body,status,app_version,created_at) VALUES
    ('fresh2','web','w1','p1','Second submission','new','2.0',1),
    ('actioned','web','w1','p1','Already actioned','actioned','2.0',1),
    ('hidden','foreign','w2','p3','Other tenant','new','2.0',1);`)
}

describe('feedback batch review in native HTTP', () => {
  afterEach(closeFixtures)

  test('reviews multiple selected rows and redirects back to the selected filter', async () => {
    const { request, sqlite, batchCalls } = fixture()
    addFeedback(sqlite)
    const response = await request(ACTION, post(['fresh', 'fresh2']))

    expect({ status: response.status, redirect: response.headers.get('location'), batchCalls }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      redirect: DETAIL_NEW,
      batchCalls: ['webBulkReviewFeedback'],
    })

    const rows = sqlite.prepare("SELECT id, status FROM feedback WHERE id IN ('fresh', 'fresh2') ORDER BY id").all()

    expect(rows).toMatchObject([
      { id: 'fresh', status: 'reviewed' },
      { id: 'fresh2', status: 'reviewed' },
    ])
  })

  test('does not write any selected row if another is stale, from a different source, or foreign', async () => {
    const { request, sqlite, batchCalls } = fixture()
    addFeedback(sqlite)
    const responses = await Promise.all([
      request(ACTION, post(['fresh', 'elsewhere'])),
      request(ACTION, post(['fresh', 'hidden'])),
      request(ACTION, post(['fresh', 'actioned'])),
    ])

    expect(responses.map(({ status }) => status)).toStrictEqual([HTTP_NOT_FOUND, HTTP_NOT_FOUND, HTTP_CONFLICT])
    expect(batchCalls).toHaveLength(0)
    expect(sqlite.prepare("SELECT status FROM feedback WHERE id = 'fresh'").get()).toMatchObject({ status: 'new' })
  })

  test('rejects empty, duplicate, oversized, and cross-origin selections before Core writes', async () => {
    const { request, batchCalls } = fixture()
    const oversized = Array.from({ length: MAX_BULK_FEEDBACK_COUNT + 1 }, (_unused, index) => `row-${index}`)
    const responses = await Promise.all([
      request(ACTION, post([])),
      request(ACTION, post(['fresh', 'fresh'])),
      request(ACTION, post(oversized)),
      request(ACTION, post(['fresh'], 'https://another.example')),
    ])

    expect(responses.map(({ status }) => status)).toStrictEqual([
      HTTP_BAD_REQUEST,
      HTTP_BAD_REQUEST,
      HTTP_BAD_REQUEST,
      HTTP_FORBIDDEN,
    ])
    expect(batchCalls).toHaveLength(0)
  })

  test('does not resubmit a single selected row when the transport loses a committed result', async () => {
    const { request, sqlite, batchCalls } = fixture('owner', 'lost')
    const result = await request(ACTION, post(['fresh']))

    expect({ status: result.status, batchCalls }).toStrictEqual({
      status: HTTP_BAD_GATEWAY,
      batchCalls: ['webBulkReviewFeedback'],
    })

    const html = await result.text()

    expect(html).toContain('Unable to complete the feedback request.')
    expect(html).not.toContain('fixture: reply lost')
    expect(sqlite.prepare("SELECT status FROM feedback WHERE id = 'fresh'").get()).toMatchObject({ status: 'reviewed' })
  })

  test('retains scoped source links and legacy rating aggregates without a compatibility route', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec(`
      UPDATE feedback SET rating = 1, rating_scale = 'thumbs' WHERE id = 'fresh';
      UPDATE feedback SET rating = 4, rating_scale = 'five_star' WHERE id = 'seen';
    `)
    const response = await request(`/feedback/web?${SCOPE}`)
    const html = await response.text()

    expect(response.status).toBe(HTTP_OK)

    const sources = /<nav\b[^>]*aria-label="Feedback sources"[^>]*>(?<links>.*?)<\/nav>/su.exec(html)?.groups?.links

    expect(sources).toContain('href="/feedback/internal?workspace=alpha&amp;projectId=p1"')

    const summary = /<details\b[^>]*\bid="feedback-version-summary"[^>]*>(?<ratings>.*?)<\/details>/su.exec(html)
      ?.groups?.ratings

    expect(summary).toContain('100% positive thumbs ratings')
    expect(summary).toContain('4.0 / 5 average rating')
  })
})
