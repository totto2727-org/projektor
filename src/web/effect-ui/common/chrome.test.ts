// @vitest-environment jsdom

import { Effect, Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { featureDatabase } from '@/test/feature-fixture.ts'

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
    const select = page.querySelector('select[name="workspace"]')
    assert.instanceOf(select, HTMLSelectElement)
    const options = Array.from(select.options, ({ textContent }) => textContent)
    expect(options).toStrictEqual(['All workspaces', 'Alpha'])
    expect(select.value).toBe('alpha')
  })

  test('renders the same workspace navigation in a closed mobile disclosure and in the desktop list', async () => {
    const page = await renderChrome('/issues?workspace=alpha')
    const nav = page.querySelector('nav[aria-label="Application"]')
    assert.exists(nav)
    const mobile = nav.querySelector('details')
    const menu = mobile?.querySelector('summary')
    expect(menu?.textContent).toBe('Menu')
    expect(mobile?.open).toBe(false)
    const currentLinks = Array.from(nav.querySelectorAll('a[aria-current="page"]'), (link) => link.getAttribute('href'))
    expect(currentLinks).toStrictEqual(['/issues?workspace=alpha', '/issues?workspace=alpha'])
  })

  test('submits refresh and logout through native session controls', async () => {
    const page = await renderChrome('/?workspace=alpha')
    const form = page.querySelector('form[action="/auth/session"]')
    const refresh = form?.querySelector('button[value="login"]')
    const logout = form?.querySelector('button[value="logout"]')
    assert.instanceOf(form, HTMLFormElement)
    assert.instanceOf(refresh, HTMLButtonElement)
    assert.instanceOf(logout, HTMLButtonElement)
    expect(refresh.textContent).toBe('Refresh session')
    expect(logout.textContent).toBe('Sign out')
    expect(form.method).toBe('post')
    expect(Object.fromEntries(new FormData(form, refresh))).toStrictEqual({
      action: 'login',
      redirect_url: '/?workspace=alpha',
    })
    expect(new FormData(form, logout).getAll('action')).toStrictEqual(['logout'])
  })

  test('escapes workspace labels and renders the account without serializing user data', async () => {
    const page = await renderChrome('/?workspace=alpha', 'Alpha <em>text</em>')
    expect(page.querySelector('header > details > summary')?.textContent).toBe('Account: owner')
    expect(Predicate.isNullish(page.querySelector('script'))).toBe(true)
    expect(page.body.innerHTML).not.toContain('owner@example.test')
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
    expect(page.body.textContent).not.toContain('Refresh session')
    expect(page.querySelector('input[name="redirect_url"]')?.getAttribute('value')).toBe('/share/token?view=full')
  })
})
