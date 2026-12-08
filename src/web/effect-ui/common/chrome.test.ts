import { describe, expect, test } from '@effect/vitest'
import { Effect } from 'effect'

import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { featureDatabase } from '@/test/feature-fixture.ts'

import { loadChrome } from './chrome.ts'

const unexpectedScope = (): never => expect.fail('Public chrome must not request the signed-in scope.')

describe('application chrome at the server rendering boundary', () => {
  test('renders only authorized workspace labels, escapes them and does not serialize the account', async () => {
    const html = await runTestEffect(
      Effect.gen(function* () {
        const { db, sqlite } = featureDatabase()
        sqlite.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run('Alpha <em>text</em>', 'w1')
        const env = testEnvironment(db, 'owner@example.test', { DEFAULT_WORKSPACE_SLUG: 'alpha' })
        const request = new Request('https://front.example/issues?workspace=alpha')
        const services = yield* makeRequestServices(request, env)
        // oxlint-disable-next-line rules/no-effect-provide -- Use the request's fixture workspace to render canonical chrome.
        return yield* loadChrome.pipe(Effect.provideService(RequestServices, services))
      }),
    )

    const workspaceLabels = [...html.matchAll(/<option\b[^>]*>(?<label>[^<]*)<\/option>/gu)].map(
      ({ groups }) => groups?.label,
    )

    expect(workspaceLabels).toStrictEqual(['All workspaces', 'Alpha &lt;em&gt;text&lt;/em&gt;'])
    expect(html).toMatch(/<summary\b[^>]*>Account: owner<\/summary>/u)
    expect(html).not.toMatch(/<em\b|owner@example\.test|<script\b/u)
  })

  test('renders public navigation without attempting to resolve a private session', async () => {
    expect.hasAssertions()

    const html = await runTestEffect(
      Effect.gen(function* () {
        const { db } = featureDatabase()
        const env = testEnvironment(db, 'owner@example.test')
        const services = yield* makeRequestServices(new Request('https://front.example/share/token?view=full'), env)
        // oxlint-disable-next-line rules/no-effect-provide -- Inject a scope that fails if public chrome attempts to resolve it.
        return yield* loadChrome.pipe(Effect.provideService(RequestServices, { ...services, scope: unexpectedScope }))
      }),
    )

    expect(html).toContain('action="/auth/session"')
    expect(html).toContain('>Sign in</button>')
    expect(html).not.toContain('Refresh session')
    expect(html).toContain('name="redirect_url" value="/share/token?view=full"')
  })
})
