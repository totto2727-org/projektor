import { createExecutionContext } from 'cloudflare:test'
import { Exit, Predicate, Schema, String } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedWorkspaceRoles } from '#api/test/helpers.ts'
import { requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { resetRateLimitAndFetch } from '#api/test/wiki-api-fixture.ts'
import apiWorker from '#api/worker.ts'
import {
  HTTP_CREATED,
  HTTP_MOVED_PERMANENTLY,
  HTTP_NOT_FOUND,
  HTTP_OK,
  HTTP_UNAUTHORIZED,
} from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'
import type { ApiEnv } from '#types'

const Method = Schema.Literals(['Get', 'Head', 'Post'])
const RouteKind = Schema.Literals([
  'StaticAsset',
  'AuthLogin',
  'BrandLogo',
  'ApiWiki',
  'ApiFallbackPublic',
  'ApiFallbackProtected',
])
const RedirectTarget = Schema.Literals(['SameOriginPath', 'ExternalUrl'])
const Outcome = Schema.Literals([
  'Init',
  'Ok',
  'RedirectFoundSameOrigin',
  'RedirectFoundRoot',
  'RedirectPermanent',
  'MethodNotAllowed',
  'Unauthorized',
  'NotFound',
  'ServiceUnavailable',
])

const EdgeAction = Schema.Union([
  Schema.Struct({
    name: Schema.Literal('configure'),
    params: Schema.Struct({ hasAssets: Schema.Boolean, hasAsset: Schema.Boolean, isAuth: Schema.Boolean }),
  }),
  Schema.Struct({
    name: Schema.Literals(['webStaticAsset', 'webBrandLogo']),
    params: Schema.Struct({ method: Method }),
  }),
  Schema.Struct({
    name: Schema.Literal('webAuthLogin'),
    params: Schema.Struct({ method: Method, target: RedirectTarget }),
  }),
  Schema.Struct({ name: Schema.Literal('apiLegacyWiki'), params: Schema.Struct({ hasMatchingSlug: Schema.Boolean }) }),
  Schema.Struct({ name: Schema.Literal('apiFallback'), params: Schema.Struct({ protectedPath: Schema.Boolean }) }),
])
const EdgeExpect = Schema.Struct({
  assetsAvailable: Schema.Boolean,
  assetPresent: Schema.Boolean,
  authenticated: Schema.Boolean,
  lastRoute: RouteKind,
  outcome: Outcome,
})
const EdgeStep = Schema.Struct({ action: EdgeAction, expect: EdgeExpect })
const EdgeTrace = Schema.Struct({
  spec: Schema.Literal('EdgeIngressRoutes'),
  name: Schema.String,
  steps: Schema.Array(EdgeStep),
})

const decodeEdgeTrace = Schema.decodeExit(Schema.fromJsonString(EdgeTrace))
const rawTraces = import.meta.glob<string>('./edge-ingress.traces.tmp.ndjson', {
  eager: true,
  import: 'default',
  query: '?raw',
})

const loadApiTrace = (): typeof EdgeTrace.Type => {
  const raw = rawTraces['./edge-ingress.traces.tmp.ndjson']
  assert(Predicate.isString(raw), 'Missing edge-ingress.traces.tmp.ndjson')
  const traces = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => String.isNonEmpty(line))
    .map((line) => {
      const exit = decodeEdgeTrace(line)
      assert(Exit.isSuccess(exit), 'Invalid EdgeIngressRoutes trace row')
      return exit.value
    })
  const found = traces.find((trace) => trace.name === 'api-wiki-and-fallback-ingress')
  assert(Predicate.isNotNullish(found), 'Missing api-wiki-and-fallback-ingress trace')
  return found
}

const makeAssetsFetcher = (): Fetcher => {
  const fetcher: Pick<Fetcher, 'fetch'> = {
    fetch: async (input: RequestInfo | URL): Promise<Response> => {
      await Promise.resolve()
      const target = input instanceof Request ? input.url : `${input}`
      const url = new URL(target)
      return new Response(`<html><head><title>SPA</title></head><body>${url.pathname}</body></html>`, {
        status: HTTP_OK,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    },
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Asset fetcher stub implements fetch() for Worker ASSETS binding.
  return fetcher as unknown as Fetcher
}

interface ApiIngressState {
  assetsAvailable: boolean
  authenticated: boolean
  ownerHeaders: Record<string, string>
  wikiSlug: string
}

const invokeApiWorker = async (
  state: ApiIngressState,
  path: string,
  headers?: Record<string, string>,
): Promise<Response> => {
  const workerEnv: ApiEnv = {
    ...env,
    ENVIRONMENT: 'production',
    ...(state.assetsAvailable ? { ASSETS: makeAssetsFetcher() } : { ASSETS: undefined }),
  }
  const req = new Request(`http://localhost${path}`, headers ? { headers } : undefined)
  return apiWorker.fetch(req, workerEnv, createExecutionContext())
}

const checkLegacyWiki = async (
  state: ApiIngressState,
  hasMatchingSlug: boolean,
  expected: typeof Outcome.Type,
): Promise<void> => {
  const path = hasMatchingSlug ? `/wiki?slug=${encodeURIComponent(state.wikiSlug)}` : '/wiki'
  const res = await invokeApiWorker(state, path, hasMatchingSlug ? state.ownerHeaders : undefined)
  if (expected === 'NotFound') {
    expect(res.status).toBe(HTTP_NOT_FOUND)
    return
  }
  if (expected === 'RedirectPermanent') {
    expect(res.status).toBe(HTTP_MOVED_PERMANENTLY)
    expect(res.headers.get('location')).toContain(state.wikiSlug)
    return
  }
  expect(res.status).toBe(HTTP_OK)
  expect(await res.text()).toContain('/wiki/index.html')
}

const checkFallback = async (
  state: ApiIngressState,
  protectedPath: boolean,
  expected: typeof Outcome.Type,
): Promise<void> => {
  const path = protectedPath ? '/api/issues/nonexistent/deep/fallback-probe' : '/projects/view/demo-proj'
  const headers = state.authenticated ? state.ownerHeaders : undefined
  const res = await invokeApiWorker(state, path, headers)
  if (expected === 'Unauthorized') {
    expect(res.status).toBe(HTTP_UNAUTHORIZED)
    return
  }
  if (expected === 'NotFound') {
    expect(res.status).toBe(HTTP_NOT_FOUND)
    return
  }
  expect(res.status).toBe(HTTP_OK)
}

describe('EdgeIngressRoutes FSL conformance replay (3-Worker API: GET /wiki and GET *)', () => {
  test('replays api-wiki-and-fallback-ingress against real API Worker + Core + D1', async () => {
    const trace = loadApiTrace()
    const { workspace, owner } = await seedWorkspaceRoles()
    const ownerHeaders = authHeaders(owner.token, workspace.slug)
    const wikiSlug = `legacy-redirect-${workspace.slug}`
    const created = await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        ownerHeaders,
        JSON.stringify({ title: 'Legacy Wiki Page', slug: wikiSlug, content: 'Body' }),
      ),
    )
    expect(created.status).toBe(HTTP_CREATED)

    const state: ApiIngressState = {
      assetsAvailable: true,
      authenticated: false,
      ownerHeaders,
      wikiSlug,
    }

    await runInOrder(trace.steps, async ({ action, expect: expected }) => {
      if (action.name === 'configure') {
        state.assetsAvailable = action.params.hasAssets
        state.authenticated = action.params.isAuth
        return
      }
      if (action.name === 'apiLegacyWiki') {
        await checkLegacyWiki(state, action.params.hasMatchingSlug, expected.outcome)
        return
      }
      if (action.name === 'apiFallback') {
        await checkFallback(state, action.params.protectedPath, expected.outcome)
      }
    })
  })
})
