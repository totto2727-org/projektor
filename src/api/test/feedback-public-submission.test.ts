import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { hashFeedbackToken } from '#commands/feedback.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { mintSource, postSource } from './feedback-source-fixture.ts'
import { configureCore, env, getCoreLimiterCalls } from './fixture-api.ts'
import { authHeaders, seedProjectFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { seedRateLimitCounter } from './rate-limit-reset.ts'
import { IdListResponse, IdResponse, readNativeJson } from './response-json.ts'

const FeedbackSourceCredentials = Schema.Struct({ id: Schema.String, token: Schema.String })
const FeedbackIdResponse = Schema.Struct({ id: Schema.String.check(Schema.isUUID(4)) })

const readStoredFeedback = async function readStoredFeedback(id: string): Promise<Record<string, unknown> | null> {
  return env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(id).first()
}

// RATE_LIMIT_FEEDBACK_MAX and _IP_MAX are both 5 in vite.config.ts — seed to the cap.
// (seedRateLimitCounter waits out the tail of a window first — PROJ-637.)
const seedRateLimitAtCap = async function seedRateLimitAtCap(key: string): Promise<void> {
  await seedRateLimitCounter(key, 5)
}

describe('feedback submit (public) — unavailable rate limiter', () => {
  test('fails open (201, not 500) when the rate limiter is unavailable (PROJ-867)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture)
    await configureCore({ FIXTURE_LIMITER_MODE: 'reject' })
    try {
      const res = await fetchNativeApi(
        'http://localhost/api/feedback/submit',
        requestOptionsWithBody(
          'POST',
          { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          JSON.stringify({ body: 'Still works' }),
        ),
      )
      const calls = await getCoreLimiterCalls()

      expect(calls).toBe(2)
      expect(res.status).toBe(201)
    } finally {
      await configureCore()
    }
  })
})

describe('feedback submit (public) — stored feedback', () => {
  test('accepts a body-only submission, stores missing fields as SQL NULL, and returns only its ID', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const source = await readNativeJson(await postSource(testFixture), FeedbackSourceCredentials)
    const start = currentEpochSeconds()
    const res = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${source.token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ body: 'Love it' }),
      ),
    )

    expect(res.status).toBe(201)

    const data = await readNativeJson(res, FeedbackIdResponse)

    expect(data).toStrictEqual({ id: data.id })

    const row = await readStoredFeedback(data.id)

    expect(row).toMatchObject({
      body: 'Love it',
      id: data.id,
      project_id: testFixture.projectId,
      source_id: source.id,
      status: 'new',
      workspace_id: testFixture.workspaceId,
    })

    const SubmittedAt = Schema.Int.check(Schema.isBetween({ minimum: start, maximum: currentEpochSeconds() }))
    const BodyOnlyFields = Schema.Struct({
      app_version: Schema.Null,
      created_at: SubmittedAt,
      linked_issue_id: Schema.Null,
      rating: Schema.Null,
      rating_scale: Schema.Null,
      source_url: Schema.Null,
      submitter_label: Schema.Null,
    })

    expect(row).toSatisfy(Schema.is(BodyOnlyFields))
  })

  test('stores a thumbs-down rating and empty metadata without filling in missing feedback text', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture)
    const res = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ rating: -1, ratingScale: 'thumbs', submitterLabel: '', sourceUrl: '', appVersion: '' }),
      ),
    )

    expect(res.status).toBe(201)

    const { id } = await readNativeJson(res, IdResponse)
    const row = await readStoredFeedback(id)

    expect(row).toMatchObject({
      app_version: '',
      rating: -1,
      rating_scale: 'thumbs',
      source_url: '',
      submitter_label: '',
    })
    expect(row?.body).toBeNull()
  })
})

describe('feedback submit (public) — project resolution, source and payload rejection', () => {
  test('resolves project/workspace from the source, ignoring body-supplied ids', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture)
    const res = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ body: 'x', projectId: '00000000-0000-0000-0000-000000000000' }),
      ),
    )

    expect(res.status).toBe(201)

    const { id } = await readNativeJson(res, IdResponse)
    const row = await env.DB.prepare('SELECT project_id FROM feedback WHERE id = ?')
      .bind(id)
      .first<{ project_id: string }>()

    expect(row?.project_id).toBe(testFixture.projectId)
  })

  test('rejects an unknown token with 401', async () => {
    const res = await fetchNativeApi('http://localhost/api/feedback/submit', {
      body: JSON.stringify({ body: 'x' }),
      headers: { Authorization: 'Bearer nope', 'Content-Type': 'application/json' },
      method: 'POST',
    })

    expect(res.status).toBe(401)
  })

  test('rejects a revoked source with 401', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture)
    const list = await fetchNativeApi(`http://localhost/api/projects/${testFixture.projectId}/feedback-sources`, {
      headers: authHeaders(testFixture.token, testFixture.slug),
    })
    const [{ id }] = await readNativeJson(list, IdListResponse)
    await fetchNativeApi(`http://localhost/api/projects/${testFixture.projectId}/feedback-sources/${id}`, {
      headers: authHeaders(testFixture.token, testFixture.slug),
      method: 'DELETE',
    })
    const res = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ body: 'x' }),
      ),
    )

    expect(res.status).toBe(401)
  })

  test('rejects an inactive source with 403', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture)
    const list = await fetchNativeApi(`http://localhost/api/projects/${testFixture.projectId}/feedback-sources`, {
      headers: authHeaders(testFixture.token, testFixture.slug),
    })
    const [{ id }] = await readNativeJson(list, IdListResponse)
    await fetchNativeApi(
      `http://localhost/api/projects/${testFixture.projectId}/feedback-sources/${id}`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(testFixture.token, testFixture.slug),
        JSON.stringify({ isActive: false }),
      ),
    )
    const res = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ body: 'x' }),
      ),
    )

    expect(res.status).toBe(403)
  })

  test.each([
    ['an empty submission', '{}'],
    ['malformed JSON', '{'],
    ['JSON null', 'null'],
  ])('returns 400 for %s', async (_label, body) => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture)
    const res = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody('POST', { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body),
    )

    expect(res.status).toBe(400)
  })
})

describe('feedback submit (public) — CORS', () => {
  test('sets Access-Control-Allow-Origin only for a listed origin', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture, { name: 'W', allowedOrigins: ['https://acme.test'] })

    const allowed = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Origin: 'https://acme.test',
        },
        JSON.stringify({ body: 'x' }),
      ),
    )

    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('https://acme.test')

    const other = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Origin: 'https://acme.test.example',
        },
        JSON.stringify({ body: 'x' }),
      ),
    )

    expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })

  test.each([
    { kind: 'invalid JSON', allowedOrigins: '[', ip: '192.0.2.41' },
    { kind: 'a string containing the origin', allowedOrigins: '"https://acme.test.example"', ip: '192.0.2.42' },
    { kind: 'JSON null', allowedOrigins: 'null', ip: '192.0.2.43' },
  ])(
    'does not store feedback with or without Origin when the stored CORS configuration is $kind',
    async ({ allowedOrigins, ip }) => {
      const testFixture = await seedProjectFixture({ role: 'owner' })
      const { id, token } = await readNativeJson(await postSource(testFixture), FeedbackSourceCredentials)
      await env.DB.prepare('UPDATE feedback_sources SET allowed_origins = ? WHERE id = ?')
        .bind(allowedOrigins, id)
        .run()

      const submit = async (corsHeaders?: { Origin: string }): Promise<Response> =>
        fetchNativeApi(
          'http://localhost/api/feedback/submit',
          requestOptionsWithBody(
            'POST',
            {
              Authorization: `Bearer ${token}`,
              'CF-Connecting-IP': ip,
              'Content-Type': 'application/json',
              ...corsHeaders,
            },
            JSON.stringify({ body: 'Not stored' }),
          ),
        )
      const first = await submit({ Origin: 'https://acme.test' })
      const second = await submit()

      expect([first.status, second.status]).toStrictEqual([500, 500])
      expect([first, second].some((response) => response.headers.has('Access-Control-Allow-Origin'))).toBe(false)

      const row = await env.DB.prepare('SELECT COUNT(*) AS count FROM feedback WHERE source_id = ?')
        .bind(id)
        .first<{ count: number }>()

      expect(row?.count).toBe(0)
    },
  )

  test('answers OPTIONS preflight with 204 and permissive CORS headers', async () => {
    const res = await fetchNativeApi('http://localhost/api/feedback/submit', {
      method: 'OPTIONS',
      headers: { Origin: 'https://acme.test', 'Access-Control-Request-Method': 'POST' },
    })

    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://acme.test')
    expect(res.headers.get('Access-Control-Allow-Headers')).toContain('Authorization')
  })
})

describe('feedback submit (public) — rate limits', () => {
  test('429s once the per-token limit (RATE_LIMIT_FEEDBACK_MAX) is exceeded', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture)
    const tokenHash = await runTestEffect(hashFeedbackToken(token))
    await seedRateLimitAtCap(`feedback:${tokenHash}`)

    const res = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ body: 'x' }),
      ),
    )

    expect(res.status).toBe(429)
  })

  test('429s once the per-IP limit (RATE_LIMIT_FEEDBACK_IP_MAX) is exceeded', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const token = await mintSource(testFixture)
    // No CF-Connecting-IP header in tests, so the route falls back to the fixed
    // '127.0.0.1' key.
    await seedRateLimitAtCap('feedback-ip:127.0.0.1')

    const res = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ body: 'x' }),
      ),
    )

    expect(res.status).toBe(429)
  })
})
