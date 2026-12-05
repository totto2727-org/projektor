import type { ExecutionContext } from '@cloudflare/workers-types'
import api from 'virtual:production-api-entrypoint'

import { FixtureInitialization } from '#tests/fixture-initialization.ts'
import type { ApiEnv } from '#types'

import type FixtureCore from './core.worker'

// Preserve the real API's hosted namespace and scheduled forwarding.
export { RateLimiter, WorkspaceHub } from 'virtual:production-api-entrypoint'

const readiness = new FixtureInitialization<{ migrations: number }>()

type FixtureApiEnv = ApiEnv & {
  CORE: Pick<FixtureCore, 'initializeFixture' | 'reinitializeFixture'>
}

const fixtureApi = {
  async fetch(request: Request, env: FixtureApiEnv, context: ExecutionContext): Promise<Response> {
    // The adapter only invokes Core RPC. It has no DB binding, even for fixtures.
    await readiness.run(async () => env.CORE.initializeFixture())
    if (new URL(request.url).pathname === '/_fixture/reinitialize' && request.method === 'POST') {
      return Response.json(await env.CORE.reinitializeFixture())
    }
    return api.fetch(request, env, context)
  },
  scheduled: api.scheduled,
}

// oxlint-disable-next-line import/no-default-export -- Workerd loads the test API fetch handler from the default export.
export default fixtureApi
