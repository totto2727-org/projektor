import { WorkerEnvironment, WorkerExecutionContext } from 'alchemy/Cloudflare/Workers'
import { Cause, Predicate, Effect, Schema } from 'effect'

import type { CoreEnv } from '#types/env.ts'

/** Persistent resources belong to Core. OAuth signing stays in the API adapter. */
export type CoreEnvironment = Omit<CoreEnv, 'JWT_SECRET' | 'ASSETS'> &
  Readonly<{
    /** Local-only lifecycle capability, created by the Worker and never serialized. */
    invocation?: Readonly<{ waitUntil: (promise: Promise<unknown>) => void }>
  }>

export type CoreEnvironmentSource = Effect.Effect<CoreEnvironment, never, WorkerEnvironment | WorkerExecutionContext>

const hasMethods = function hasMethods(value: unknown, methods: Readonly<string[]>): boolean {
  return (
    Predicate.isObjectOrArray(value) &&
    methods.every((key) => key in value && Predicate.isFunction(Reflect.get(value, key)))
  )
}

const kvMethods = ['get', 'put', 'delete', 'list', 'getWithMetadata'] as const

const hasStorageBindings = function hasStorageBindings(get: (key: string) => unknown): boolean {
  return (
    hasMethods(get('DB'), ['prepare', 'batch', 'exec', 'withSession', 'dump']) &&
    hasMethods(get('KV'), kvMethods) &&
    hasMethods(get('OAUTH_KV'), kvMethods) &&
    hasMethods(get('R2'), ['get', 'head', 'put', 'delete', 'list', 'createMultipartUpload', 'resumeMultipartUpload'])
  )
}

const isMissingBinding = Schema.is(Schema.Undefined)

/**
 * Validate native binding capabilities at the sole untyped runtime boundary.
 *
 * @param {unknown} value The raw bindings and configuration available to the Core Worker.
 * @returns {boolean} Whether the value implements the required Core environment.
 */
// oxlint-disable-next-line rules/no-type-predicate -- Core callers need to narrow the original native storage bindings after validating their inherited methods.
export const isCoreEnvironment = function isCoreEnvironment(value: unknown): value is CoreEnvironment {
  if (!Predicate.isObjectOrArray(value)) {
    return false
  }
  const get = (key: string): unknown => Reflect.get(value, key)
  if (!hasStorageBindings(get)) {
    return false
  }
  const environment = get('ENVIRONMENT')
  if (environment !== 'development' && environment !== 'staging' && environment !== 'production') {
    return false
  }
  if (!Predicate.isString(get('CF_ACCESS_TEAM_DOMAIN')) || !Predicate.isString(get('CF_ACCESS_AUDIENCE'))) {
    return false
  }
  const optionalStrings = [
    'DEV_USER_EMAIL',
    'BOOTSTRAP_SECRET',
    'ADMIN_EMAILS',
    'DEFAULT_WORKSPACE_SLUG',
    'DEFAULT_WORKSPACE_NAME',
    'AUTO_JOIN_ROLE',
    'WORKSPACE_DOMAIN_MAP',
    'RATE_LIMIT_AUTH_MAX',
    'RATE_LIMIT_API_MAX',
    'RATE_LIMIT_WINDOW_SECS',
    'RATE_LIMIT_AUTH_FAIL_MAX',
    'RATE_LIMIT_FEEDBACK_MAX',
    'RATE_LIMIT_FEEDBACK_IP_MAX',
    'STORAGE_QUOTA_BYTES',
    'CORS_ALLOWED_ORIGINS',
    'WORKSPACE_SUBDOMAIN_ROUTING',
    'PUBLIC_READ_ONLY',
    'RATE_LIMIT_TEST_EPOCH',
    'RATE_LIMIT_TEST_NOW_MS',
    'BRAND_NAME',
    'BRAND_MARK',
    'BRAND_ACCENT',
    'BRAND_ON_ACCENT',
    'BRAND_LOGO_URL',
    'WIKI_NOTIFICATION_RETENTION_DAYS',
    'AGENT_SESSION_RETENTION_DAYS',
    'ACTIVITY_RETENTION_DAYS',
    'FILE_CLAIM_TTL_SECONDS',
  ] satisfies Readonly<(keyof CoreEnvironment)[]>
  if (!optionalStrings.every((key) => isMissingBinding(get(key)) || Predicate.isString(get(key)))) {
    return false
  }
  const namespaceKeys = ['WORKSPACE_HUB', 'RATE_LIMITER']
  if (!namespaceKeys.every((key) => isMissingBinding(get(key)) || hasMethods(get(key), ['idFromName', 'get']))) {
    return false
  }
  return isMissingBinding(get('invocation')) || hasMethods(get('invocation'), ['waitUntil'])
}

/** A stable Effect description, resolved anew inside each native invocation. */
export const coreEnvironment: CoreEnvironmentSource = Effect.gen(function* () {
  const env = yield* WorkerEnvironment
  const context = yield* WorkerExecutionContext
  const resolved: unknown = {
    ...env,
    invocation: {
      waitUntil: (promise: Promise<unknown>) => {
        context.raw.waitUntil(promise)
      },
    },
  }
  if (!isCoreEnvironment(resolved)) {
    return yield* Effect.die(new Cause.IllegalArgumentError('Invalid Core Worker bindings'))
  }
  return resolved
})
