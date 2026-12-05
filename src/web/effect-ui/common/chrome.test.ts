// @vitest-environment jsdom

import { Effect, Predicate } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'
import { featureDatabase } from '@/features/planning/action-test-fixture.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'

import { loadChrome } from './chrome.ts'

const unexpectedScope = (): never => expect.fail('Public chrome must not request the signed-in scope.')

const renderChrome = async (path: string, workspaceName = 'Alpha'): Promise<Document> =>
  runTestEffect(
    Effect.gen(function* () {
      const { db, sqlite } = featureDatabase()
      sqlite.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(workspaceName, 'w1')
      const env = testEnvironment(db, 'owner@example.test', { DEFAULT_WORKSPACE_SLUG: 'alpha' })
      const services = yield* makeRequestServices(new Request(`https://front.example${path}`), env)
      const html = yield* loadChrome.pipe(Effect.provideService(RequestServices, services))
      return new DOMParser().parseFromString(html, 'text/html')
    }),
  )

describe('native application navigation', () => {
  test('keeps workspace scope in navigation without leaking an unauthorized workspace', async () => {
    const page = await renderChrome('/issues?workspace=alpha')
    expect(page.querySelector('nav a[aria-current="page"]')?.getAttribute('href')).toBe('/issues?workspace=alpha')
    const options = Array.from(
      page.querySelectorAll('select[name="workspace"] option'),
      ({ textContent }) => textContent,
    )
    expect(options).toStrictEqual(['All workspaces', 'Alpha'])
  })

  test('escapes workspace labels and renders a native logout button', async () => {
    const page = await renderChrome('/?workspace=alpha', 'Alpha <em>text</em>')
    const form = page.querySelector('form[action="/auth/session"]')
    expect(form?.querySelector('button')?.textContent).toBe('Sign out')
    expect(page.querySelector('option[value="alpha"]')?.textContent).toBe('Alpha <em>text</em>')
    expect(Predicate.isNotNullish(page.querySelector('em'))).toBe(false)
  })

  test('renders public navigation without attempting to resolve a private session', async () => {
    expect.hasAssertions()
    const html = await runTestEffect(
      Effect.gen(function* () {
        const { db } = featureDatabase()
        const env = testEnvironment(db, 'owner@example.test')
        const services = yield* makeRequestServices(new Request('https://front.example/share/token?view=full'), env)
        return yield* loadChrome.pipe(Effect.provideService(RequestServices, { ...services, scope: unexpectedScope }))
      }),
    )
    const page = new DOMParser().parseFromString(html, 'text/html')
    expect(page.querySelector('form[action="/auth/session"] button')?.textContent).toBe('Sign in')
    expect(page.querySelector('input[name="redirect_url"]')?.getAttribute('value')).toBe('/share/token?view=full')
  })
})
