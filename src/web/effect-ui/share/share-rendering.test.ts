// @vitest-environment jsdom

import { afterAll, afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { defaultBrand } from '#contracts/deployment-brand.ts'
import { HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import type { ShareBindings } from './share-routes.ts'
import {
  closeShareDatabases,
  fixture,
  ISSUE_TOKEN,
  LOGO_PATH,
  parsePage,
  shareHarness,
  SHARE_PATH,
} from './share-test-fixture.ts'

describe('native public share rendering', () => {
  const harness = shareHarness()
  afterEach(closeShareDatabases)

  afterAll(harness.dispose)

  test('renders a sanitized share page from one capability RPC without JavaScript or a session', async () => {
    const storage = await fixture(harness)
    const lookup = vi.spyOn(storage.core, 'webSharedIssue')
    const outgoing = vi.spyOn(globalThis, 'fetch')
    const response = await storage.request(`${SHARE_PATH}?token=wrong`, { headers: { cookie: 'session=ignored' } })
    const document = await parsePage(response)
    expect(response.status).toBe(HTTP_OK)
    expect(lookup.mock.calls).toStrictEqual([[ISSUE_TOKEN]])
    expect(outgoing).not.toHaveBeenCalled()
    expect(document.querySelector('script[src], script[type="module"]')).toBeNull()
    expect({
      title: document.title,
      issue: document.querySelector('main h1')?.textContent,
      table: document.querySelector('table tbody td:last-child')?.textContent,
      body: document.querySelector('#shared-issue-description strong')?.textContent,
      project: document.querySelector('article header')?.textContent.includes('Demo (DEMO)'),
      diagram: Boolean(document.querySelector('.mermaid')),
      publicField: document.querySelector('dl dd')?.textContent,
      signIn: document.querySelector('.share-notice a')?.getAttribute('href'),
    }).toStrictEqual({
      title: 'Shared Issue - Acme',
      issue: 'Public issue',
      table: 'Two',
      body: 'SSR body',
      project: true,
      diagram: true,
      publicField: 'Production',
      signIn: '/',
    })
  })

  test('does not disclose internal fields or unsafe HTML in the rendered description', async () => {
    const storage = await fixture(harness)
    const response = await storage.request()
    const html = await response.text()
    expect(html).not.toContain('privateScript()')
    expect(html).not.toMatch(/href="javascript:/u)
    expect(['Internal secret', 'Private value'].filter((text) => html.includes(text))).toStrictEqual([])
  })

  test('renders branding and capability logo without allowing a remote stylesheet to read the page', async () => {
    const storage = await fixture(harness)
    const response = await storage.request()
    const document = await parsePage(response)
    expect({
      cache: response.headers.get('cache-control'),
      referrer: response.headers.get('referrer-policy'),
      robots: document.querySelector('meta[name="robots"]')?.getAttribute('content'),
      favicon: document.querySelector('link[rel="icon"]')?.getAttribute('href'),
    }).toStrictEqual({
      cache: 'private, no-store',
      referrer: 'no-referrer',
      robots: 'noindex, nofollow',
      favicon: LOGO_PATH,
    })
    expect(document.querySelector('main')?.getAttribute('style')).toContain('#123456')
    expect(document.querySelector('link[rel="stylesheet"]')).toBeNull()
    expect(document.documentElement.outerHTML).not.toContain('/api/workspaces/acme/brand/logo')
  })

  test('uses deployment defaults and an empty description when workspace overrides are absent', async () => {
    const storage = await fixture(harness)
    storage.sqlite.exec("UPDATE issues SET body = ''; UPDATE workspaces SET brand = '{}'")
    const response = await harness.request(() => ({
      core: storage.core,
      brand: { ...defaultBrand, name: 'Hosted Projektor' },
    }))
    const document = await parsePage(response)
    expect(document.title).toBe('Shared Issue - Hosted Projektor')
    expect(document.querySelector('.share-empty')?.textContent).toBe('No description.')
    expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe('/favicon.svg')
  })

  test('renders a missing share page without resolving any bindings', async () => {
    const resolve = vi.fn<() => ShareBindings>()
    const response = await harness.request(resolve, '/share')
    const document = await parsePage(response)
    expect(response.status).toBe(HTTP_NOT_FOUND)
    expect(document.querySelector('h1')?.textContent).toBe('Link not found or expired')
    expect(resolve).not.toHaveBeenCalled()
  })
})
