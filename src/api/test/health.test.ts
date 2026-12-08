import { describe, expect, test } from '@effect/vitest'
import { Effect } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'

import { PublicApi } from '#api/routes/config.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { fetchNativeApi } from './native-fetch.ts'

describe('handles GET /health', () => {
  test('returns 200 ok', async () => {
    const res = await fetchNativeApi('http://localhost/health')

    expect(res.status).toBe(200)

    const body = await res.json()

    expect(body).toStrictEqual({ ok: true })
  })

  test('is also reachable under /api/health (open, no auth)', async () => {
    const res = await fetchNativeApi('http://localhost/api/health')

    expect(res.status).toBe(200)

    const body = await res.json()

    expect(body).toStrictEqual({ ok: true })
  })

  test('decodes the public status and brand through the generated client', async () => {
    const readStatus = Effect.gen(function* () {
      const client = yield* HttpApiClient.make(PublicApi, { baseUrl: 'http://localhost' })
      const health = yield* client.status.apiHealth()
      const brand = yield* client.status.brand()
      return { health, brand }
    }).pipe(
      // oxlint-disable-next-line rules/no-effect-provide -- Route the generated HTTP client to the native API test binding.
      Effect.provideService(FetchHttpClient.Fetch, fetchNativeApi),
    )
    const { health, brand } = await runTestEffect(readStatus)

    expect(health).toStrictEqual({ ok: true })
    expect(brand.name).not.toBe('')
  })
})

describe('auth middleware', () => {
  test('rejects requests with no Authorization header', async () => {
    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: { 'X-Workspace-Slug': 'anything' },
    })

    expect(res.status).toBe(401)
  })

  test('rejects requests with a bad token', async () => {
    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: {
        Authorization: 'Bearer not-a-real-token',
        'X-Workspace-Slug': 'anything',
      },
    })

    expect(res.status).toBe(401)
  })
})

/*
 * ─── SPA catch-all ────────────────────────────────────────────────────────────
 * ASSETS binding is absent in the test environment, so the catch-all returns 404.
 * These tests verify: (a) API routes are unaffected, (b) unmatched paths hit the
 * catch-all and 404, (c) issue pretty-URL paths also hit the catch-all and 404.
 */

describe('covers SPA catch-all (ASSETS absent in test env)', () => {
  test('returns 404 for unmatched non-API paths', async () => {
    const res = await fetchNativeApi('http://localhost/some-random-path')

    expect(res.status).toBe(404)
  })

  test('returns 404 for issue pretty-URL paths (ASSETS absent in test env)', async () => {
    const res = await fetchNativeApi('http://localhost/projects/PROJ/issues/87/some-title')

    expect(res.status).toBe(404)
  })

  test('does not intercept /api/health — still returns 200', async () => {
    const res = await fetchNativeApi('http://localhost/api/health')

    expect(res.status).toBe(200)
  })

  test('does not intercept /health — still returns 200', async () => {
    const res = await fetchNativeApi('http://localhost/health')

    expect(res.status).toBe(200)
  })

  test('returns 404 for /wiki/:slug pretty-URL paths (ASSETS absent in test env)', async () => {
    const res = await fetchNativeApi('http://localhost/wiki/some-page')

    expect(res.status).toBe(404)
  })

  test('returns 404 for the legacy /wiki?slug= redirect route (ASSETS absent in test env)', async () => {
    const res = await fetchNativeApi('http://localhost/wiki?slug=some-page')

    expect(res.status).toBe(404)
  })
})

/*
 * PROJ-517 finding 4: worker.ts's SSR wikiSlugMatch regex must stay anchored the same
 * way as apps/web/src/islands/WikiPage.tsx's slugFromPathname, or a request like
 * /wiki/roadmap/anything would match server-side (injecting Roadmap's real SSR
 * metadata) while the client renders empty — a server/client routing disagreement.
 * The full route (worker.ts's `app.get("*", ...)`) isn't reachable in this test env
 * (ASSETS is absent, see the describe block above), so this asserts the regex itself
 * directly — kept in sync with the literal in worker.ts.
 */
describe('covers SSR wiki-path regex (worker.ts wikiSlugMatch, PROJ-517 finding 4)', () => {
  const wikiSlugMatch = /^\/wiki\/(?<slug>[^/]+)\/?$/u

  test('matches a bare single-segment slug', () => {
    expect(wikiSlugMatch.exec('/wiki/roadmap')?.groups?.slug).toBe('roadmap')
  })

  test('matches a single-segment slug with a trailing slash', () => {
    expect(wikiSlugMatch.exec('/wiki/roadmap/')?.groups?.slug).toBe('roadmap')
  })

  test('does not match extra path segments after the slug', () => {
    expect(wikiSlugMatch.exec('/wiki/roadmap/anything/at/all')).toBeNull()
  })
})
