import { Effect, Layer } from 'effect'
import { HttpRouter } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- HtmlServer is only exported from effect/ui/html.
import { HtmlServer } from 'effect/ui/html'
import { afterAll, describe, expect, test } from 'vite-plus/test'

import { defaultBrand } from '#contracts/deployment-brand.ts'
import { HTTP_METHOD_NOT_ALLOWED, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { SharedIssue } from '#contracts/web-schemas/share.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { helpRoutes } from '@/effect-ui/help-routes.ts'
import { shareRoutes } from '@/effect-ui/share/share-routes.ts'

const origin = 'https://projektor.example'
const template =
  '<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="app"><!--app-html--></div></body></html>'

const notFoundShare = Effect.fail(coreFailure(HTTP_NOT_FOUND, 'Share link not found'))

const missingCore: {
  fetch: (request: Request) => Promise<Response>
  webSharedIssue: (token: string) => Promise<string>
} = {
  fetch: async (request) => {
    await request.text()
    return new Response(undefined, { status: HTTP_NOT_FOUND })
  },
  webSharedIssue: async () => runTestEffect(coreReply('webSharedIssue', SharedIssue, notFoundShare)),
}

const bindings = Effect.succeed({ brand: defaultBrand, core: missingCore })
const combinedRoutes = Layer.merge(
  helpRoutes((page) => HtmlServer.document(template, page)),
  shareRoutes(bindings),
)

describe('discovery-metrics web help and share surfaces', () => {
  const { dispose, handler } = HttpRouter.toWebHandler(combinedRoutes, { disableLogger: true })

  afterAll(dispose)

  test('serves /help publicly and rejects missing /share routes and unsafe logo methods', async () => {
    const helpRes = await handler(new Request(`${origin}/help`))
    expect(helpRes.status).toBe(HTTP_OK)
    expect(helpRes.headers.get('content-type')).toContain('text/html')

    const shareRoot = await handler(new Request(`${origin}/share`))
    expect(shareRoot.status).toBe(HTTP_NOT_FOUND)

    const missingShare = await handler(new Request(`${origin}/share/unknown-token`))
    expect(missingShare.status).toBe(HTTP_NOT_FOUND)

    const unsafeLogo = await handler(new Request(`${origin}/api/share/unknown-token/logo`, { method: 'POST' }))
    expect(unsafeLogo.status).toBe(HTTP_METHOD_NOT_ALLOWED)
  })
})
