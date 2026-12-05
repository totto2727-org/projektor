import { Data, Iterable, Predicate, Schema } from 'effect'

import api, { scheduled } from '#api/worker.ts'
import type { ApiEnv } from '#types'

import type NativeFixtureCore from './core.worker'
import type { FixtureConfiguration } from './core.worker'

export { RateLimiter, WorkspaceHub } from '#api/worker.ts'

class FixturePolicyError extends Data.TaggedError('FixturePolicyError')<Readonly<{ message: string }>> {}

type SessionFactory = NativeFixtureCore['fixtureSession']
type FixtureEnvironment = ApiEnv &
  Readonly<{
    CORE_FIXTURE_CONFIGURATION?: string
    CORE: ApiEnv['CORE'] & {
      fixtureSession: (...args: Parameters<SessionFactory>) => Promise<ReturnType<SessionFactory>>
    }
  }>

const isFixtureSetting = Schema.is(Schema.NullOr(Schema.String))

const configuration = function configuration(value: string | undefined): FixtureConfiguration | undefined {
  if (Predicate.isNullish(value)) {
    return undefined
  }
  const parsed: unknown = JSON.parse(value)
  if (!Predicate.isObject(parsed)) {
    throw new FixturePolicyError({ message: 'Invalid native API fixture policy' })
  }
  const settings: Record<string, string | null> = {}
  Iterable.forEach(Object.entries(parsed), ([key, item]) => {
    if (!isFixtureSetting(item)) {
      throw new FixturePolicyError({ message: `Invalid fixture policy: ${key}` })
    }
    settings[key] = item
  })
  return settings
}

/**
 * Native RPC stubs are owned by their invocation. Construct the configured
 * Core session inside the actual API request, never in the Vitest driver's
 * earlier setup context. This wrapper has no storage or production export.
 *
 * @param {FixtureEnvironment} env The fixture bindings for the current native API request.
 * @returns {Promise<ApiEnv>} The API environment configured with the request-local Core session.
 */
const requestEnvironment = async function requestEnvironment(env: FixtureEnvironment): Promise<ApiEnv> {
  const core = await env.CORE.fixtureSession(configuration(env.CORE_FIXTURE_CONFIGURATION))
  return { ...env, CORE: core }
}

// oxlint-disable-next-line import/no-default-export -- Workerd loads the native test API fetch handler from the default export.
export default {
  async fetch(request: Request, env: FixtureEnvironment, context: ExecutionContext): Promise<Response> {
    return api.fetch(request, await requestEnvironment(env), context)
  },
  async scheduled(controller: ScheduledController, env: FixtureEnvironment, context: ExecutionContext): Promise<void> {
    return scheduled(controller, await requestEnvironment(env), context)
  },
} satisfies ExportedHandler<FixtureEnvironment>
