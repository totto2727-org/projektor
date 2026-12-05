import { Context, Effect, Layer, Predicate, Schema, String } from 'effect'
import { HttpMiddleware, HttpRouter, HttpServerError, HttpServerResponse } from 'effect/http'
import { makeCoreClient } from 'projektor/core-client'

import { apiReply } from '#api/services/reply.ts'
import { ApiDevelopmentBootstrap } from '#contracts/api-auth.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED, HTTP_MOVED_PERMANENTLY, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { safeDecodeURIComponent } from '#contracts/urls.ts'
import type { ApiEnv } from '#types'

import { jsonBody } from './http/body.ts'
import { ApiRequest } from './http/request.ts'
import { authenticatedRoute, fromApiResponse, jsonResponse, publicRoute, requestErrorResponse } from './http/route.ts'
import { injectWikiMetadata, resolveWikiPageForSsr } from './lib/wiki-ssr.ts'
import { authMiddleware } from './middleware/auth.ts'
import { rateLimitMiddleware } from './middleware/rate-limit.ts'
import { workspaceMiddleware } from './middleware/workspace.ts'
import {
  createOAuthProvider,
  isOAuthAccessToken,
  isOAuthProviderPath,
  // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
  oauthProviderRateLimited,
} from './oauth/provider.ts'
import { StatusRoutes } from './routes/config.ts'
import { apiRoutes } from './routes/route-catalog.ts'

const fetchAsset = (assets: Fetcher, url: URL): Effect.Effect<Response, unknown> =>
  Effect.tryPromise({ try: async () => assets.fetch(new Request(url)), catch: (error) => error })

const notFound = HttpServerResponse.text('404 Not Found', { status: HTTP_NOT_FOUND })

const workspaceApiGroups = new Set([
  'projects',
  'issues',
  'issue-links',
  'wiki',
  'files',
  'task-types',
  'task-statuses',
  'custom-fields',
  'sprints',
  'agents',
  'file-claims',
  'issue-leases',
  'agent-messages',
  'feedback-sources',
])

const fallbackPolicies = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, ApiRequest | R> =>
  Effect.gen(function* () {
    const { request } = yield* ApiRequest
    const [, root, group, key, nested] = new URL(request.url).pathname.split('/')
    if (
      root === 'mcp' ||
      (root === 'api' &&
        Predicate.isNotNullish(group) &&
        (workspaceApiGroups.has(group) ||
          (group === 'workspaces' && Predicate.isNotNullish(key)) ||
          (group === 'playbooks' && nested === 'compose')))
    ) {
      return yield* authMiddleware(
        workspaceMiddleware(handler, {
          allowQueryWorkspaceFallback: group === 'files' && request.method === 'GET',
        }),
      )
    }
    if (root === 'oauth' || (root === 'api' && (group === 'workflow' || group === 'playbooks'))) {
      return yield* authMiddleware(handler)
    }
    return yield* handler
  })
const fallbackAssetPath = function fallbackAssetPath(pathname: string, wikiSlugMatch: RegExpExecArray | null): string {
  if (/^\/projects\/[^/]+\/issues\/\d+\//u.test(pathname)) {
    return '/issues/view/index.html'
  }
  if (/^\/projects\/view\/[^/]+/u.test(pathname)) {
    return '/projects/view/index.html'
  }
  if (pathname.startsWith('/share/')) {
    return '/share/view/index.html'
  }
  if (/^\/feedback\/[^/]+/u.test(pathname)) {
    return '/feedback/view/index.html'
  }
  return wikiSlugMatch ? '/wiki/view/index.html' : '/index.html'
}

const legacyWiki = Effect.gen(function* () {
  const { env, request } = yield* ApiRequest
  const url = new URL(request.url)
  if (!env.ASSETS) {
    return notFound
  }
  const slug = url.searchParams.get('slug')
  if (Predicate.isNotNullish(slug) && String.isNonEmpty(slug)) {
    const page = yield* resolveWikiPageForSsr(slug)
    if (page) {
      return HttpServerResponse.redirect(page.url, { status: HTTP_MOVED_PERMANENTLY })
    }
  }
  return fromApiResponse(yield* fetchAsset(env.ASSETS, new URL('/wiki/index.html', url)))
})

const assetFallback = Effect.gen(function* () {
  const { env, request } = yield* ApiRequest
  const url = new URL(request.url)
  if (!env.ASSETS) {
    return notFound
  }
  const wikiSlugMatch = /^\/wiki\/(?<slug>[^/]+)\/?$/u.exec(url.pathname)
  const assetPath = fallbackAssetPath(url.pathname, wikiSlugMatch)
  const response = yield* fetchAsset(env.ASSETS, new URL(assetPath, url))
  if (wikiSlugMatch?.groups) {
    const slug = safeDecodeURIComponent(wikiSlugMatch.groups.slug)
    const page =
      Predicate.isNotNullish(slug) && String.isNonEmpty(slug) ? yield* resolveWikiPageForSsr(slug) : undefined
    if (page) {
      return fromApiResponse(injectWikiMetadata(response, page, new URL(url.pathname, url).toString()))
    }
  }
  return fromApiResponse(response)
})

const recoverResponse = Effect.matchEffect({
  onFailure: requestErrorResponse,
  onSuccess: Effect.succeed<HttpServerResponse.HttpServerResponse>,
})
const assetFallbackHandler = fallbackPolicies(recoverResponse(assetFallback))

const legacyRoutes = [
  publicRoute('GET', '/bootstrap', async ({ env, request, url }) => {
    const result = await apiReply(
      ApiDevelopmentBootstrap,
      makeCoreClient(env.CORE).apiBootstrap(
        request.headers.get('X-Bootstrap-Secret') ?? url.searchParams.get('setup_secret') ?? undefined,
        request.url,
      ),
    )
    return jsonResponse(result)
  }),
  authenticatedRoute('GET', '/api/workspaces', async ({ env, identity }) =>
    jsonResponse(
      await apiReply(ApiResults.apiListWorkspaces, makeCoreClient(env.CORE).apiListWorkspaces(identity.actor)),
    ),
  ),
  authenticatedRoute('POST', '/api/workspaces', async ({ env, request, identity }) => {
    const input = await jsonBody(request)
    const reply = makeCoreClient(env.CORE).apiCreateWorkspace(identity.actor, input)
    return jsonResponse(await apiReply(ApiResults.apiCreateWorkspace, reply), HTTP_CREATED)
  }),
  authenticatedRoute({ method: 'GET', conditional: true }, '/api/projects', async ({ env, identity, url }) => {
    const includeArchived = url.searchParams.get('includeArchived') === 'true'
    const reply = makeCoreClient(env.CORE).apiListProjects(identity.actor, includeArchived)
    return jsonResponse(await apiReply(ApiResults.apiListProjects, reply))
  }),
  HttpRouter.route('GET', '/wiki', recoverResponse(legacyWiki)),
  HttpRouter.route('GET', '*', assetFallbackHandler),
]

const pathsWithoutLimit = new Set(['/api/health', '/api/config/brand'])
const rateLimited = (path: string): boolean =>
  !pathsWithoutLimit.has(path) &&
  ['/api', '/mcp', '/.well-known', '/oauth'].some((prefix) => path === prefix || path.startsWith(`${prefix}/`))

const handleRoutingError = (
  error: HttpServerError.HttpServerError,
): Effect.Effect<HttpServerResponse.HttpServerResponse, HttpServerError.HttpServerError, ApiRequest> =>
  error.reason instanceof HttpServerError.RouteNotFound
    ? fallbackPolicies(Effect.succeed(notFound))
    : Effect.fail(error)

const PublicPolicies = HttpRouter.middleware<{ handles: HttpServerError.HttpServerError }>()(
  (handler) =>
    Effect.gen(function* () {
      const { env, request } = yield* ApiRequest
      const path = new URL(request.url).pathname
      const handled = Effect.catchIf(handler, HttpServerError.isHttpServerError, handleRoutingError)
      if (path === '/api/feedback/submit' && ['POST', 'OPTIONS'].includes(request.method)) {
        return yield* handled
      }
      const app = rateLimited(path) ? rateLimitMiddleware(handled) : handled
      const publicDiscovery =
        request.method !== 'OPTIONS' &&
        (path === '/.well-known/oauth-authorization-server' ||
          /^\/\.well-known\/oauth-protected-resource\/mcp\/[^/]+$/u.test(path))
      if (publicDiscovery) {
        return yield* app
      }
      const allowed = new Set(
        (env.CORS_ALLOWED_ORIGINS ?? '')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean),
      )
      return yield* app.pipe(
        HttpMiddleware.cors({
          allowedOrigins: (origin) => allowed.has(origin),
          allowedHeaders: ['Authorization', 'Content-Type', 'Cf-Access-Jwt-Assertion', 'X-Workspace-Slug'],
        }),
      )
    }),
  { global: true },
)

const routes = HttpRouter.addAll([...legacyRoutes, ...apiRoutes])

const api = HttpRouter.toWebHandler(Layer.mergeAll(routes, PublicPolicies, StatusRoutes), {
  routerConfig: {
    ignoreTrailingSlash: false,
    ignoreDuplicateSlashes: false,
    caseSensitive: true,
    maxParamLength: 8192,
  },
})

const fetchApi = async (request: Request, env: ApiEnv, executionCtx: ExecutionContext): Promise<Response> =>
  api.handler(request, Context.make(ApiRequest, { request, env, executionCtx }))

/**
 * The physical cron remains API-owned, with persistent maintenance inside Core.
 *
 * @param {ScheduledController} _controller The trigger metadata supplied by the Worker runtime.
 * @param {ApiEnv} env The API environment with the private Core binding.
 * @param {ExecutionContext} ctx The execution context that keeps maintenance alive after the handler returns.
 */
// oxlint-disable-next-line typescript/require-await -- The hook registers background work without waiting and async preserves Promise<void> plus rejection of synchronous registration failures.
export const scheduled = async function scheduled(
  _controller: ScheduledController,
  env: ApiEnv,
  ctx: ExecutionContext,
): Promise<void> {
  ctx.waitUntil(apiReply(Schema.Null, makeCoreClient(env.CORE).apiMaintenance()))
}

/*
 * Only provider-shaped OAuth credentials enter the provider. Browser Access,
 * opaque tokens, development identity, and public viewer retain their precedence.
 */
const oauthProvider = createOAuthProvider({ fetch: fetchApi })
// oxlint-disable-next-line import/no-default-export -- Cloudflare Workers loads the API fetch and scheduled handlers from the default export.
export default {
  async fetch(request: Request, env: ApiEnv, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (isOAuthProviderPath(pathname)) {
      // Orca still needs DCR. Restore the pre-fix code once Orca supports CIMD.
      const limited = await oauthProviderRateLimited(request, env)
      return limited ?? oauthProvider.fetch(request, env, ctx)
    }
    if (isOAuthAccessToken(request)) {
      return oauthProvider.fetch(request, env, ctx)
    }
    return fetchApi(request, env, ctx)
  },
  scheduled,
} satisfies ExportedHandler<ApiEnv>

export { RateLimiter } from './lib/rate-limiter-do.ts'
export { WorkspaceHub } from './realtime/workspace-hub.ts'
