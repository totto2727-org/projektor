import { afterEach, assert, describe, expect, test } from '@effect/vitest'
import { Predicate } from 'effect'

import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_OK,
} from '#contracts/http-status.ts'
import { STRUCTURED_BODY_BUDGET } from '#contracts/structured-body-budget.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import { ORIGIN, SCOPE, UNTRUSTED_BODY, closeFixtures, fixture } from './test-fixture.ts'

const INDEX = `/feedback?${SCOPE}`
const DETAIL = `/feedback/web?${SCOPE}`
const REVIEW = `/feedback/web/review?${SCOPE}`
const CONVERT = `/feedback/web/convert?${SCOPE}`
const ESCAPED_BODY = '&lt;img src=x onerror="alert(1)"&gt; Please improve search'
const STATE_SCRIPT = /<script\b[^>]*\bid="state"[^>]*>(?<json>.*?)<\/script>/su
const FEEDBACK_ERROR_TITLE = /<title\b[^>]*>Feedback request not completed · Projektor<\/title>/u

const post = (feedbackId: string, origin: string = ORIGIN): RequestInit => ({
  method: 'POST',
  headers: { Origin: origin },
  body: new URLSearchParams({ feedbackId }),
})

describe('feedback native read routes', () => {
  afterEach(closeFixtures)

  test('server-renders only the selected project sources and their summary', async () => {
    const { request } = fixture()
    const response = await request(INDEX)

    expect({
      status: response.status,
      cache: response.headers.get('cache-control'),
      referrer: response.headers.get('referrer-policy'),
    }).toStrictEqual({
      status: HTTP_OK,
      cache: 'private, no-store',
      referrer: 'same-origin',
    })

    const html = await response.text()

    expect(html).toMatch(/<title\b[^>]*>Feedback · Projektor<\/title>/u)
    expect(html).toMatch(
      /<a\b[^>]*href="\/feedback\/web\?workspace=alpha&amp;projectId=p1"[^>]*>Web widget<\/a>(?:(?!<\/li>).)*2 submissions/su,
    )
    expect(html).not.toMatch(/href="[^"]*\/feedback\/(?:other|foreign)[^"]*"/u)
  })

  test('filters server-side and renders untrusted submissions as inert text', async () => {
    const { request } = fixture()
    const response = await request(`${DETAIL}&status=new`)
    const html = await response.text()
    const filters = /<nav\b[^>]*aria-label="Filter feedback by status"[^>]*>(?<links>.*?)<\/nav>/su.exec(html)?.groups
      ?.links
    assert(Predicate.isString(filters))

    expect({
      status: response.status,
      referrer: response.headers.get('referrer-policy'),
      newFilterActive: /<a\b[^>]*aria-current="page"[^>]*>New<\/a>/u.test(filters),
    }).toStrictEqual({
      status: HTTP_OK,
      referrer: 'same-origin',
      newFilterActive: true,
    })

    const submission = /<article\b[^>]*>(?<body>.*?)<\/article>/su.exec(html)?.groups?.body

    expect(submission).toContain(ESCAPED_BODY)
    expect(html).not.toMatch(/<img\b|<script\b(?![^>]*\btype="application\/json")/iu)

    const state = STATE_SCRIPT.exec(html)?.groups?.json
    assert(Predicate.isString(state))

    expect(state).not.toMatch(/Please improve search|~props|web-hash/u)
    expect(html).toMatch(
      /<form method="post" action="\/feedback\/web\/review\?workspace=alpha&amp;projectId=p1">(?:(?!<\/form>).)*<button\b[^>]*type="submit"[^>]*>Mark reviewed<\/button>/su,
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

    const pages = await Promise.all(responses.map(async (response) => response.text()))

    expect(pages.every((html) => FEEDBACK_ERROR_TITLE.test(html))).toBe(true)
  })

  test('validates the status query instead of broadening the selected filter', async () => {
    const { request } = fixture()
    const result = await request(`${DETAIL}&status=broken`)

    expect(result.status).toBe(HTTP_BAD_REQUEST)
    await expect(result.text()).resolves.not.toMatch(/<article\b/u)
  })

  test('renders a source with no submissions or summary', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec("DELETE FROM feedback WHERE source_id = 'web'")
    const response = await request(DETAIL)

    expect(response.status).toBe(HTTP_OK)

    const html = await response.text()

    expect(html).toContain('0 total submissions')
    expect(html).not.toContain('Submissions by version')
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

    await expect(reviewed.text()).resolves.toContain(ESCAPED_BODY)
    expect(sqlite.prepare("SELECT status FROM feedback WHERE id='fresh'").get()).toMatchObject({ status: 'reviewed' })
  })

  test('blocks cross-origin, opaque-origin, originless, and sibling-source forms without writing', async () => {
    const { request, sqlite } = fixture()
    const replies = await Promise.all([
      request(REVIEW, post('fresh', 'https://other.example')),
      request(REVIEW, post('fresh', 'null')),
      request(REVIEW, { method: 'POST', body: new URLSearchParams({ feedbackId: 'fresh' }) }),
      request(REVIEW, post('elsewhere')),
    ])

    expect(replies.map(({ status }) => status)).toStrictEqual([
      HTTP_FORBIDDEN,
      HTTP_FORBIDDEN,
      HTTP_FORBIDDEN,
      HTTP_NOT_FOUND,
    ])

    const rows = sqlite.prepare("SELECT id, status FROM feedback WHERE id IN ('elsewhere', 'fresh') ORDER BY id").all()

    expect(rows).toMatchObject([
      { id: 'elsewhere', status: 'new' },
      { id: 'fresh', status: 'new' },
    ])
  })

  test('rejects oversized form bodies before applying a valid feedback ID', async () => {
    const { request, sqlite } = fixture()
    const extra = 'x'.repeat(Number(STRUCTURED_BODY_BUDGET))
    const result = await request(REVIEW, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({ feedbackId: 'fresh', extra }),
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

const CREATE_SOURCE = `/feedback/new?${SCOPE}`
const MANAGE_SOURCE = `/feedback/web/manage?${SCOPE}`
const TOKEN_CODE = /<pre\b[^>]*><code>(?<token>fbk_[^<]+)<\/code><\/pre>/u
const sourcePost = (operation: 'pause' | 'resume' | 'rotate' | 'revoke', confirmed = false): RequestInit => {
  const body = new URLSearchParams({ operation })
  if (confirmed) {
    body.set('confirmed', 'yes')
  }
  return { method: 'POST', headers: { Origin: ORIGIN }, body }
}

describe('feedback native source management', () => {
  afterEach(closeFixtures)

  test('creates a source via the native form and reveals its credential only there', async () => {
    const { request, sqlite } = fixture()
    const listing = await request(INDEX)

    await expect(listing.text()).resolves.toMatch(
      /<form\b[^>]*method="post" action="\/feedback\/new\?workspace=alpha&amp;projectId=p1"[^>]*><label for="source-name">Source name/u,
    )

    const result = await request(CREATE_SOURCE, {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: new URLSearchParams({
        name: ' Native form ',
        description: ' New source ',
        origins: 'https://client.example\nhttps://another.example',
      }),
    })
    const html = await result.text()
    const token = TOKEN_CODE.exec(html)?.groups?.token
    assert(Predicate.isString(token))

    expect({
      status: result.status,
      cache: result.headers.get('cache-control'),
      referrer: result.headers.get('referrer-policy'),
    }).toStrictEqual({
      status: HTTP_CREATED,
      cache: 'private, no-store',
      referrer: 'no-referrer',
    })

    const stored = sqlite
      .prepare("SELECT id,name,description,token_hash,allowed_origins FROM feedback_sources WHERE name='Native form'")
      .get()

    expect(stored).toMatchObject({
      name: 'Native form',
      description: 'New source',
      allowed_origins: '["https://client.example","https://another.example"]',
    })

    assert(Predicate.isString(stored?.id))
    const state = STATE_SCRIPT.exec(html)?.groups?.json
    assert(Predicate.isString(state))

    expect({
      hasToken: token.startsWith('fbk_'),
      hasSourceLink: html.includes(`href="/feedback/${stored.id}?workspace=alpha&amp;projectId=p1"`),
      hashLeaksToken: stored.token_hash === token,
      tokenInState: state.includes(token),
    }).toStrictEqual({
      hasToken: true,
      hasSourceLink: true,
      hashLeaksToken: false,
      tokenInState: false,
    })

    const source = await request(`/feedback/${stored.id}?${SCOPE}`)
    const sourceDetail = await source.text()

    expect({ status: source.status, revealsToken: sourceDetail.includes(token) }).toStrictEqual({
      status: HTTP_OK,
      revealsToken: false,
    })
  })
})

describe('feedback native source management (continued)', () => {
  afterEach(closeFixtures)

  test('allows pause and resume without disabling the token', async () => {
    const { request, sqlite } = fixture()
    const response = await request(DETAIL)

    await expect(response.text()).resolves.toMatch(
      /<form method="post" action="\/feedback\/web\/manage\?workspace=alpha&amp;projectId=p1"><button\b[^>]*name="operation" value="pause"[^>]*>Pause source<\/button>/u,
    )

    const pause = await request(MANAGE_SOURCE, sourcePost('pause'))
    const paused = sqlite.prepare("SELECT is_active, token_hash FROM feedback_sources WHERE id='web'").get()
    const resume = await request(MANAGE_SOURCE, sourcePost('resume'))
    const active = sqlite.prepare("SELECT is_active, token_hash FROM feedback_sources WHERE id='web'").get()

    expect([pause.status, resume.status]).toStrictEqual([HTTP_SEE_OTHER, HTTP_SEE_OTHER])
    expect(paused).toMatchObject({ is_active: 0, token_hash: 'web-hash' })
    expect(active).toMatchObject({ is_active: 1, token_hash: 'web-hash' })
  })

  test('requires confirmation before rotating or revoking and scopes the source to the project', async () => {
    const { request, sqlite } = fixture()
    const missingConfirmation = await request(MANAGE_SOURCE, sourcePost('rotate'))
    const wrongProject = await request('/feedback/web/manage?workspace=alpha&projectId=p2', sourcePost('revoke', true))
    const rotation = await request(MANAGE_SOURCE, sourcePost('rotate', true))
    const token = TOKEN_CODE.exec(await rotation.text())?.groups?.token
    const revoke = await request(MANAGE_SOURCE, sourcePost('revoke', true))
    const resumeRevoked = await request(MANAGE_SOURCE, sourcePost('resume'))

    expect({
      statuses: [missingConfirmation.status, wrongProject.status, rotation.status, revoke.status, resumeRevoked.status],
      rotationReferrer: rotation.headers.get('referrer-policy'),
    }).toStrictEqual({
      statuses: [HTTP_BAD_REQUEST, HTTP_NOT_FOUND, HTTP_OK, HTTP_SEE_OTHER, HTTP_CONFLICT],
      rotationReferrer: 'no-referrer',
    })
    expect(token).toMatch(/^fbk_/u)

    const stored = sqlite.prepare("SELECT is_active, token_hash, revoked_at FROM feedback_sources WHERE id='web'").get()
    const detail = await request(DETAIL)

    await expect(detail.text()).resolves.toContain('This feedback source is revoked.')
    expect(stored?.revoked_at).toStrictEqual(expect.any(Number))
    expect(stored?.token_hash).not.toBe('web-hash')
  })
})
