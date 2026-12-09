/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Context, Effect, Layer, MutableRef, Option, Predicate, String } from 'effect'
import { HttpBody, HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { deploymentBrand } from '#contracts/deployment-brand.ts'
import { HTTP_FOUND, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { limitStructuredHttpBody } from '#contracts/structured-body-budget.ts'

import { attachmentRoutes } from './effect-ui/attachments/routes.ts'
import { loadChrome } from './effect-ui/common/chrome.ts'
import { feedbackRoutes } from './effect-ui/feedback/routes.ts'
import { helpResponse } from './effect-ui/help-routes.ts'
import { issueRoutes } from './effect-ui/issues/routes.ts'
import { planningRoutes } from './effect-ui/planning/routes.ts'
import { projectCatalogRoutes, projectOverviewRoutes } from './effect-ui/projects/routes.ts'
import { settingsRoutes } from './effect-ui/settings/routes.ts'
import { shareRoutes } from './effect-ui/share/share-routes.ts'
import { wikiRoutes } from './effect-ui/wiki/wiki-routes.ts'
import { downloadFile } from './file-download.ts'
import { downloadLogo, matchLogoRoute } from './logo-download.ts'
import { isWebEnvironment, makeRequestServices, RequestServices } from './request.ts'
import type { Env, PageFailure } from './request.ts'
import { sessionNavigation } from './session-navigation.ts'

type FrontendEnvironment = Env & Readonly<{ ASSETS: Pick<Fetcher, 'fetch'> }>

class WebBindings extends Context.Service<WebBindings, FrontendEnvironment>()('projektor/web/Bindings') {}

type WebApplication = Readonly<{
  handler: (request: Request, context: Context.Context<WebBindings>) => Promise<Response>
}>

const privateHeaders = { 'cache-control': 'private, no-store' }
const methodNotAllowed = 405
const assetPaths = [
  '/assets/*',
  '/fonts/*',
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/manifest.json',
] as const
const serveAsset = Effect.gen(function* () {
  const { ASSETS } = yield* WebBindings
  const incoming = yield* HttpServerRequest.HttpServerRequest
  const request = yield* HttpServerRequest.toWeb(incoming)
  const response = yield* Effect.tryPromise({
    try: async () => ASSETS.fetch(request),
    catch: (error) => error,
  }).pipe(
    Effect.orElseSucceed(
      () => new Response('Asset unavailable.', { status: HTTP_INTERNAL_SERVER_ERROR, headers: privateHeaders }),
    ),
  )
  return HttpServerResponse.raw(response, { status: response.status, statusText: response.statusText })
})
const assets = HttpRouter.addAll(
  assetPaths.flatMap((path) => [HttpRouter.route('GET', path, serveAsset), HttpRouter.route('HEAD', path, serveAsset)]),
)

const report = (error: PageFailure): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe({ error: error.message }, { status: error.status, headers: privateHeaders })

const session = HttpRouter.add('*', '/auth/session', (incoming) =>
  HttpServerRequest.toWeb(incoming).pipe(
    Effect.flatMap((request) =>
      sessionNavigation(request).pipe(Effect.match({ onFailure: report, onSuccess: (response) => response })),
    ),
  ),
)

const login = HttpRouter.add('*', '/auth/login', (incoming) =>
  Effect.gen(function* () {
    if (incoming.method !== 'GET' && incoming.method !== 'HEAD') {
      return HttpServerResponse.empty({ status: methodNotAllowed, headers: { allow: 'GET, HEAD' } })
    }
    const request = yield* HttpServerRequest.toWeb(incoming)
    const { origin, searchParams } = new URL(request.url)
    const next = searchParams.get('redirect_url') ?? '/'
    const parsed = yield* Effect.option(Effect.try(() => new URL(next.startsWith('/') ? next : '/', origin)))
    const location = Option.match(parsed, {
      onNone: () => '/',
      onSome: (url) => (url.origin === origin ? `${url.pathname}${url.search}${url.hash}` : '/'),
    })
    return HttpServerResponse.redirect(location, { status: HTTP_FOUND, headers: privateHeaders })
  }),
)

const file = HttpRouter.add(
  '*',
  '/api/files/:id',
  Effect.flatMap(RequestServices, ({ request }) =>
    downloadFile(request).pipe(Effect.match({ onSuccess: (response) => response, onFailure: report })),
  ),
)

const workspaceLogo = HttpRouter.add(
  '*',
  '/api/workspaces/:workspace/brand/logo',
  Effect.flatMap(RequestServices, ({ request, url }) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return Effect.succeed(HttpServerResponse.empty({ status: methodNotAllowed, headers: { allow: 'GET, HEAD' } }))
    }
    const route = matchLogoRoute(url.pathname)
    return Predicate.isNullish(route)
      ? Effect.succeed(HttpServerResponse.empty({ status: HTTP_NOT_FOUND }))
      : downloadLogo(request, route).pipe(Effect.match({ onSuccess: (response) => response, onFailure: report }))
  }),
)

const share = shareRoutes(Effect.map(WebBindings, (env) => ({ core: env.CORE, brand: deploymentBrand(env) })))

const chromeSlot = '<div id="projektor-chrome"></div>'
const withChrome = (
  response: HttpServerResponse.HttpServerResponse,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> => {
  const { body } = response
  if (!(body instanceof HttpBody.Uint8Array)) {
    return Effect.succeed(response)
  }
  const { text, contentType } = body
  if (Predicate.isNullish(text) || !String.startsWith(contentType, 'text/html') || !String.includes(text, chromeSlot)) {
    return Effect.succeed(response)
  }
  return Effect.gen(function* () {
    const { url } = yield* RequestServices
    if (url.pathname === '/help') {
      return response
    }
    const chrome = yield* loadChrome
    return HttpServerResponse.setBody(
      response,
      HttpBody.text(
        text.replace(chromeSlot, () => chrome),
        contentType,
      ),
    )
  })
}

const makeApplication = (document: typeof viteDocument): WebApplication => {
  const help = HttpRouter.add(
    'GET',
    '/help',
    Effect.flatMap(WebBindings, (env) => helpResponse(document, deploymentBrand(env))),
  )
  const projects = Layer.merge(projectCatalogRoutes(document), projectOverviewRoutes(document))
  const applicationRoutes = Layer.mergeAll(
    file,
    workspaceLogo,
    attachmentRoutes(),
    projects,
    issueRoutes(document),
    wikiRoutes(document),
    feedbackRoutes(document),
    settingsRoutes(document),
    planningRoutes(document),
  )
  const useRequest = HttpRouter.middleware<{ provides: RequestServices }>()(
    (app) =>
      Effect.gen(function* () {
        const env = yield* WebBindings
        const incoming = yield* HttpServerRequest.HttpServerRequest
        const request = yield* HttpServerRequest.toWeb(incoming)
        const services = yield* makeRequestServices(request, env)
        return yield* app.pipe(
          Effect.flatMap(withChrome),
          // oxlint-disable-next-line rules/no-effect-provide -- Supply the current browser request and bindings to routes and shell rendering.
          Effect.provideService(RequestServices, services),
        )
      }),
    { global: true },
  )
  return HttpRouter.toWebHandler(Layer.mergeAll(assets, help, share, session, login, applicationRoutes, useRequest), {
    disableLogger: true,
    middleware: limitStructuredHttpBody,
  })
}

const applicationPromise = MutableRef.make<Promise<WebApplication> | undefined>(undefined)

const loadApplication = async (): Promise<WebApplication> => {
  try {
    // Workerd inspects exports before the Vite dev server has its transformed HTML document.
    const { document } = await import('virtual:effect/ui/document')
    return makeApplication(document)
  } catch (error) {
    MutableRef.set(applicationPromise, undefined)
    throw error
  }
}

const getApplication = async (): Promise<WebApplication> => {
  const existing = MutableRef.get(applicationPromise)
  if (existing) {
    return existing
  }
  const pending = loadApplication()
  MutableRef.set(applicationPromise, pending)
  return pending
}

const isFrontendEnvironment = (env: FrontendEnvironment): boolean => {
  if (!isWebEnvironment(env)) {
    return false
  }
  const binding = env.ASSETS
  return Predicate.isObjectOrArray(binding) && Predicate.isFunction(Reflect.get(binding, 'fetch'))
}
export default {
  async fetch(request: Request, env: FrontendEnvironment): Promise<Response> {
    if (!isFrontendEnvironment(env)) {
      return new Response('Frontend is unavailable.', { status: HTTP_INTERNAL_SERVER_ERROR, headers: privateHeaders })
    }
    const active = await getApplication()
    return active.handler(request, WebBindings.context(env))
  },
} satisfies ExportedHandler<FrontendEnvironment>
