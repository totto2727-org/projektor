import { afterAll, afterEach, assert, describe, expect, test, vi } from '@effect/vitest'

import { HTTP_BAD_GATEWAY, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import {
  closeShareDatabases,
  fixture,
  ISSUE_TOKEN,
  LOGO_CONTENT,
  LOGO_KEY,
  LOGO_PATH,
  shareHarness,
} from './share-test-fixture.ts'

const invalidated = [
  ['expired', 'UPDATE share_tokens SET expires_at = 1'],
  ['deleted', 'DELETE FROM share_tokens'],
  ['membership revoked', 'DELETE FROM workspace_members'],
  ['grant revoked', "UPDATE workspace_members SET role = 'member'"],
  ['archived', 'UPDATE projects SET archived_at = 2'],
  ['issue deleted', 'DELETE FROM issues'],
] as const

describe('native share Core capability boundary', () => {
  const harness = shareHarness()

  afterEach(closeShareDatabases)

  afterAll(harness.dispose)

  test.each(invalidated)('rechecks live authorization for both page and logo when %s', async (_case, change) => {
    const storage = await fixture(harness)
    const access = vi.spyOn(storage.env.R2, 'get')
    storage.sqlite.exec(change)
    const [page, logo] = await Promise.all([storage.request(), storage.request(LOGO_PATH)])

    expect([page.status, logo.status]).toStrictEqual([HTTP_NOT_FOUND, HTTP_NOT_FOUND])
    expect(access).not.toHaveBeenCalled()
    await expect(page.text()).resolves.toContain('<h1>Link not found or expired</h1>')
  })

  test('gets the logo through the private binding without forwarding browser credentials', async () => {
    const storage = await fixture(harness)
    const [get, head] = await Promise.all([
      storage.request(LOGO_PATH, { headers: { cookie: 'private=session', authorization: 'Bearer ignored' } }),
      storage.request(LOGO_PATH, { method: 'HEAD' }),
    ])

    expect([get.status, head.status]).toStrictEqual([HTTP_OK, HTTP_OK])
    expect({
      get: get.headers.get('content-type'),
      head: head.headers.get('content-type'),
      cached: get.headers.get('cache-control'),
    }).toStrictEqual({
      get: 'image/png',
      head: 'image/png',
      cached: 'private, no-store',
    })
    await expect(get.text()).resolves.toBe(LOGO_CONTENT)
    expect(head.body).toBeNull()
    expect(
      vi.mocked(storage.core.fetch).mock.calls.map(([request]) => [request.method, request.url, [...request.headers]]),
    ).toContainEqual(['GET', `https://core.internal/share-logo/${ISSUE_TOKEN}`, []])
  })

  test('streams the logo and propagates reader cancellation through Core to storage', async () => {
    const storage = await fixture(harness)
    const object = await storage.env.R2.get(LOGO_KEY)
    assert.exists(object)
    await object.body.cancel()
    const cancel = vi.fn<(reason: unknown) => void>()
    const bytes = new TextEncoder().encode(LOGO_CONTENT)
    vi.spyOn(storage.env.R2, 'get').mockResolvedValue(
      Object.assign(object, {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes)
          },
          cancel,
        }),
      }),
    )
    const response = await storage.request(LOGO_PATH)
    assert.exists(response.body)
    const reader = response.body.getReader()
    const first = await reader.read()

    expect(first.value).toStrictEqual(bytes)

    await reader.cancel('client disconnected')

    expect(cancel).toHaveBeenCalledWith('client disconnected')
  })

  test('keeps simultaneous native requests bound to their own Core service', async () => {
    const [alpha, beta] = await Promise.all([fixture(harness, 'Alpha issue'), fixture(harness, 'Beta issue')])
    const responses = await Promise.all([alpha.request(), beta.request()])
    const [alphaHtml, betaHtml] = await Promise.all(responses.map(async (response) => response.text()))

    expect(alphaHtml).toContain('<h1>Alpha issue</h1>')
    expect(alphaHtml).not.toContain('Beta issue')
    expect(betaHtml).toContain('<h1>Beta issue</h1>')
    expect(betaHtml).not.toContain('Alpha issue')
  })

  test('keeps malformed Core replies out of the public HTML', async () => {
    const storage = await fixture(harness)
    vi.spyOn(storage.core, 'webSharedIssue').mockResolvedValue('sensitive Core diagnostics')
    const response = await storage.request()
    const html = await response.text()

    expect(response.status).toBe(HTTP_BAD_GATEWAY)
    expect(html).toContain('Unable to load the shared issue.')
    expect(html).not.toContain('sensitive Core diagnostics')
  })
})
