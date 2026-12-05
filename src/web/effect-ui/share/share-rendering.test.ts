import { afterAll, afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { defaultBrand } from '#contracts/deployment-brand.ts'
import { HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import type { ShareBindings } from './share-routes.ts'
import { closeShareDatabases, fixture, ISSUE_TOKEN, LOGO_PATH, shareHarness, SHARE_PATH } from './share-test-fixture.ts'

describe('native public share rendering', () => {
  const harness = shareHarness()
  afterEach(closeShareDatabases)

  afterAll(harness.dispose)

  test('renders a sanitized share page from one capability RPC without JavaScript or a session', async () => {
    const storage = await fixture(harness)
    const lookup = vi.spyOn(storage.core, 'webSharedIssue')
    const outgoing = vi.spyOn(globalThis, 'fetch')
    const response = await storage.request(`${SHARE_PATH}?token=wrong`, { headers: { cookie: 'session=ignored' } })
    const html = await response.text()
    expect({ status: response.status, lookups: lookup.mock.calls }).toStrictEqual({
      status: HTTP_OK,
      lookups: [[ISSUE_TOKEN]],
    })
    expect(outgoing).not.toHaveBeenCalled()
    expect(html).not.toMatch(/<script\b[^>]*(?:\bsrc\s*=|\btype\s*=\s*["']module["'])/iu)
    expect(html).toMatch(/<title\b[^>]*>Shared Issue - Acme<\/title>/u)
    const required = [
      '<h1>Public issue</h1>',
      '<td>Two</td>',
      '<strong>SSR body</strong>',
      'Demo (DEMO)',
      'class="mermaid"',
      '<dd>Production</dd>',
      '<a href="/">Sign in to collaborate',
    ]
    expect(required.filter((fragment) => !html.includes(fragment))).toStrictEqual([])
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
    const html = await response.text()
    expect({
      cache: response.headers.get('cache-control'),
      referrer: response.headers.get('referrer-policy'),
    }).toStrictEqual({
      cache: 'private, no-store',
      referrer: 'no-referrer',
    })
    expect(html).toMatch(/<meta\b(?=[^>]*\bname="robots")(?=[^>]*\bcontent="noindex, nofollow")[^>]*>/u)
    expect(html).toMatch(/<main\b[^>]*\bstyle="[^"]*#123456/u)
    expect(html).not.toMatch(/<link\b[^>]*\brel\s*=\s*["']stylesheet["']|\/api\/workspaces\/acme\/brand\/logo/iu)
    expect(html).toContain(`<link rel="icon" href="${LOGO_PATH}"`)
  })

  test('uses deployment defaults and an empty description when workspace overrides are absent', async () => {
    const storage = await fixture(harness)
    storage.sqlite.exec("UPDATE issues SET body = ''; UPDATE workspaces SET brand = '{}'")
    const response = await harness.request(() => ({
      core: storage.core,
      brand: { ...defaultBrand, name: 'Hosted Projektor' },
    }))
    const html = await response.text()
    expect(html).toMatch(/<title\b[^>]*>Shared Issue - Hosted Projektor<\/title>/u)
    expect(html).toContain('<p class="share-empty">No description.</p>')
    expect(html).toMatch(/<link\b(?=[^>]*\brel="icon")(?=[^>]*\bhref="\/favicon\.svg")[^>]*>/u)
  })

  test('renders a missing share page without resolving any bindings', async () => {
    const resolve = vi.fn<() => ShareBindings>()
    const response = await harness.request(resolve, '/share')
    expect(response.status).toBe(HTTP_NOT_FOUND)
    await expect(response.text()).resolves.toContain('<h1>Link not found or expired</h1>')
    expect(resolve).not.toHaveBeenCalled()
  })
})
