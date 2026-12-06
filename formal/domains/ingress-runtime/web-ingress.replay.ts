import { Exit, Iterable, Predicate, Schema, String } from 'effect'
import { afterEach, assert, describe, expect, test, vi } from 'vite-plus/test'

import { HTTP_FOUND, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'
import { inMemoryR2, testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'
import webWorker from '@/worker.ts'

vi.mock('virtual:effect/ui/document', () => ({
  document: (): string => '<!doctype html><html><body>stub</body></html>',
}))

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

const loadWebTrace = (): typeof EdgeTrace.Type => {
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
  const found = traces.find((trace) => trace.name === 'web-static-assets-auth-login-and-brand-logo')
  assert(Predicate.isNotNullish(found), 'Missing web-static-assets-auth-login-and-brand-logo trace')
  return found
}

const HTTP_METHOD_NOT_ALLOWED = 405
const origin = 'https://front.example.test'
const staticPaths = [
  '/assets/app.js',
  '/favicon.svg',
  '/fonts/inter.woff2',
  '/icon-192.png',
  '/icon-512.png',
  '/manifest.json',
] as const
const logoKey = 'w/brand-logo/logo'
const logoBytes = new TextEncoder().encode('png-logo-bytes')
const firstIndex = 0
type WebFetchEnv = typeof webWorker.fetch extends (req: Request, env: infer E) => unknown ? E : never

const databases: ReturnType<typeof createTestDatabase>[] = []

interface WebState {
  assetsAvailable: boolean
  assetPresent: boolean
  r2: R2Bucket
  baseEnv: ReturnType<typeof testEnvironment>
}

const seedWebState = async (): Promise<WebState> => {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite
    .prepare('INSERT INTO workspaces(id,name,slug,created_at,brand) VALUES(?,?,?,1,?)')
    .run('w', 'Beta', 'beta', JSON.stringify({ displayName: 'Beta', onAccent: '#ffffff', logoR2Key: logoKey }))
  database.sqlite.exec(`
    INSERT INTO users(id,email,name,created_at) VALUES ('u','u@example.test','User',1);
    INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES ('w','u','owner',1);
  `)
  const r2 = inMemoryR2()
  await r2.put(logoKey, logoBytes, { httpMetadata: { contentType: 'image/png' } })
  const baseEnv = testEnvironment(database.db, 'u@example.test', { R2: r2 })
  return { assetsAvailable: true, assetPresent: true, r2, baseEnv }
}

const buildWorkerEnv = (state: WebState): WebFetchEnv => {
  if (!state.assetsAvailable) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Deliberately omit ASSETS binding to test fail-closed 500 path.
    return { ...state.baseEnv } as unknown as WebFetchEnv
  }
  const assets: Pick<Fetcher, 'fetch'> = {
    fetch: async (input: RequestInfo | URL): Promise<Response> => {
      await Promise.resolve()
      if (!state.assetPresent) {
        return new Response('Not Found', { status: HTTP_NOT_FOUND })
      }
      const method = input instanceof Request ? input.method : 'GET'
      const body = method === 'HEAD' ? undefined : 'asset-body'
      return new Response(body, { status: HTTP_OK, headers: { 'content-type': 'application/octet-stream' } })
    },
  }
  return { ...state.baseEnv, ASSETS: assets }
}

const methodMap: Record<typeof Method.Type, string> = { Get: 'GET', Head: 'HEAD', Post: 'POST' }

const checkStaticAssets = async (
  state: WebState,
  method: typeof Method.Type,
  expected: typeof Outcome.Type,
): Promise<void> => {
  const workerEnv = buildWorkerEnv(state)
  await runInOrder(staticPaths, async (path) => {
    const res = await webWorker.fetch(new Request(`${origin}${path}`, { method: methodMap[method] }), workerEnv)
    if (expected === 'ServiceUnavailable') {
      expect(res.status).toBe(HTTP_INTERNAL_SERVER_ERROR)
    } else if (expected === 'MethodNotAllowed') {
      expect([HTTP_NOT_FOUND, HTTP_METHOD_NOT_ALLOWED]).toContain(res.status)
    } else if (expected === 'Ok') {
      expect(res.status).toBe(HTTP_OK)
    } else {
      expect(res.status).toBe(HTTP_NOT_FOUND)
    }
  })
}

const checkAuthLogin = async (
  state: WebState,
  params: { method: typeof Method.Type; target: typeof RedirectTarget.Type },
  expected: typeof Outcome.Type,
): Promise<void> => {
  const workerEnv = buildWorkerEnv(state)
  const redirect = params.target === 'SameOriginPath' ? '/issues?workspace=beta' : 'https://evil.example/phish'
  const url = `${origin}/auth/login?redirect_url=${encodeURIComponent(redirect)}`
  const res = await webWorker.fetch(new Request(url, { method: methodMap[params.method] }), workerEnv)
  if (expected === 'ServiceUnavailable') {
    expect(res.status).toBe(HTTP_INTERNAL_SERVER_ERROR)
    return
  }
  if (expected === 'MethodNotAllowed') {
    expect(res.status).toBe(HTTP_METHOD_NOT_ALLOWED)
    expect(res.headers.get('allow')).toBe('GET, HEAD')
    return
  }
  expect(res.status).toBe(HTTP_FOUND)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  expect(res.headers.get('location')).toBe(expected === 'RedirectFoundSameOrigin' ? '/issues?workspace=beta' : '/')
}

const checkBrandLogo = async (
  state: WebState,
  method: typeof Method.Type,
  expected: typeof Outcome.Type,
): Promise<void> => {
  const workerEnv = buildWorkerEnv(state)
  const res = await webWorker.fetch(
    new Request(`${origin}/api/workspaces/beta/brand/logo`, { method: methodMap[method] }),
    workerEnv,
  )
  if (expected === 'ServiceUnavailable') {
    expect(res.status).toBe(HTTP_INTERNAL_SERVER_ERROR)
  } else if (expected === 'MethodNotAllowed') {
    expect(res.status).toBe(HTTP_METHOD_NOT_ALLOWED)
    expect(res.headers.get('allow')).toBe('GET, HEAD')
  } else if (expected === 'Ok') {
    expect(res.status).toBe(HTTP_OK)
  } else {
    expect(res.status).toBe(HTTP_NOT_FOUND)
  }
}

const cleanup = (): void => {
  Iterable.forEach(databases.splice(firstIndex), (db) => {
    db.close()
  })
}

describe('EdgeIngressRoutes FSL conformance replay (Web Worker: 14 routes)', () => {
  afterEach(cleanup)

  test('replays web-static-assets-auth-login-and-brand-logo across all 14 Web routes', async () => {
    const trace = loadWebTrace()
    const state = await seedWebState()
    await runInOrder(trace.steps, async ({ action, expect: expected }) => {
      if (action.name === 'configure') {
        state.assetsAvailable = action.params.hasAssets
        state.assetPresent = action.params.hasAsset
        if (!action.params.hasAsset) {
          await state.r2.delete(logoKey)
        }
        return
      }
      if (action.name === 'webStaticAsset') {
        await checkStaticAssets(state, action.params.method, expected.outcome)
        return
      }
      if (action.name === 'webAuthLogin') {
        await checkAuthLogin(state, action.params, expected.outcome)
        return
      }
      if (action.name === 'webBrandLogo') {
        await checkBrandLogo(state, action.params.method, expected.outcome)
      }
    })
  })
})
