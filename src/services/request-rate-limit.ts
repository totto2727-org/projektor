import { Cause, Effect, MutableRef, Predicate, Result } from 'effect'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { LIMITER_TIMEOUT_MS, parseRateLimitSetting, rateLimiterObjectName } from '#contracts/request-rate-limit.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { MILLISECONDS_PER_SECOND, currentEpochMilliseconds, currentEpochSeconds } from '#contracts/time.ts'
import type { Env } from '#types'

export { LIMITER_TIMEOUT_MS, rateLimiterObjectName } from '#contracts/request-rate-limit.ts'

/** Native counter bindings and request policy only, with no application auth secrets. */
export type RequestRateLimitEnv = Pick<
  Env,
  | 'DB'
  | 'RATE_LIMITER'
  | 'ENVIRONMENT'
  | 'RATE_LIMIT_AUTH_MAX'
  | 'RATE_LIMIT_API_MAX'
  | 'RATE_LIMIT_WINDOW_SECS'
  | 'RATE_LIMIT_TEST_EPOCH'
  | 'RATE_LIMIT_TEST_NOW_MS'
>

const OAUTH_TOKEN_PART_COUNT = 3

/*
 * PROJ-658: token rotation must not refresh an OAuth grant's budget. The random
 * grant id, rather than the guessable user id alone, prevents naming another bucket.
 */
const oauthGrantKey = function oauthGrantKey(token: string): string | undefined {
  const parts = token.split(':')
  const [userId, grantId] = parts
  if (parts.length !== OAUTH_TOKEN_PART_COUNT || !isNonEmptyText(userId) || !isNonEmptyText(grantId)) {
    return undefined
  }
  return `grant:${userId}:${grantId}`
}

const RATE_LIMIT_DIGEST_PREFIX_BYTES = 8
const NO_SECONDS_REMAINING = 0

// PROJ-361: opportunistic pruning of rows several windows older than active ones.
const PRUNE_PROBABILITY = 0.01

const PRUNE_RETENTION_WINDOWS = 10

const FIRST_WINDOW_COUNT = 1
const warnedD1Fallback = MutableRef.make(false)
const pruneStaleRateLimitRows = function pruneStaleRateLimitRows(
  db: D1Database,
  windowSecs: number,
): D1PreparedStatement {
  const cutoff = currentEpochSeconds() - windowSecs * PRUNE_RETENTION_WINDOWS
  return db.prepare('DELETE FROM rate_limit WHERE window_start < ?').bind(cutoff)
}

const incrementD1Counter = (
  db: D1Database,
  key: string,
  { slot, windowSecs }: { slot: number; windowSecs: number },
): Effect.Effect<number, unknown> => {
  /*
   * PROJ-432: one transactional batch, with a SELECT because local D1 may not
   * reliably return DML RETURNING values. Same slot increments, rollover resets.
   */
  const statements = [
    db
      .prepare(`
    INSERT INTO rate_limit (key, count, window_start) VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN rate_limit.window_start = ? THEN rate_limit.count + 1 ELSE 1 END,
      window_start = ?
  `)
      .bind(key, slot, slot, slot),
    db.prepare('SELECT count FROM rate_limit WHERE key = ?').bind(key),
  ]

  // Pruning is last and cannot delete the active counter.
  if (Math.random() < PRUNE_PROBABILITY) {
    statements.push(pruneStaleRateLimitRows(db, windowSecs))
  }

  return Effect.tryPromise({
    try: async () => db.batch<{ count: number }>(statements),
    catch: (error) => error,
  }).pipe(Effect.map(([, selected]) => selected.results[0]?.count ?? FIRST_WINDOW_COUNT))
}

const incrementCounter = (
  env: RequestRateLimitEnv,
  key: string,
  { windowSecs, nowSecs }: { windowSecs: number; nowSecs: number },
): Effect.Effect<{ count: number; slot: number }, unknown> => {
  const ns = env.RATE_LIMITER
  if (ns) {
    return Effect.tryPromise({
      try: async () => {
        const stub = ns.get(ns.idFromName(rateLimiterObjectName(env, key)))
        const timeout = Promise.withResolvers<never>()
        const timer = Result.try(() =>
          setTimeout(() => {
            timeout.reject(new Cause.TimeoutError('rate limiter timed out'))
          }, LIMITER_TIMEOUT_MS),
        )
        if (Result.isFailure(timer)) {
          // Registration failure participates in the race with the RPC.
          timeout.reject(timer.failure)
        }
        try {
          return await Promise.race([stub.increment(windowSecs, nowSecs), timeout.promise])
        } finally {
          clearTimeout(Result.getOrUndefined(timer))
        }
      },
      catch: (error) => error,
    })
  }
  if (MutableRef.compareAndSet(warnedD1Fallback, false, true)) {
    hostDiagnostics.warn(
      'RATE_LIMITER Durable Object binding missing: using the deprecated D1 rate limiter. ' +
        'Declare the existing RateLimiter binding in the Alchemy Worker; the D1 fallback will be removed.',
    )
  }
  const slot = Math.floor(nowSecs / windowSecs) * windowSecs
  return Effect.map(incrementD1Counter(env.DB, key, { slot, windowSecs }), (count) => ({ count, slot }))
}

/*
 * Fixed-window policy shared by API requests and browser commands. Both adapters must
 * supply the same RATE_LIMITER namespace, not a worker-specific counter namespace.
 * Defaults: 300 IP-keyed requests, 600 bearer-keyed requests, per 60-second window.
 */
export const checkRateLimit = (
  request: Request,
  env: RequestRateLimitEnv,
): Effect.Effect<{ retryAfter: number } | undefined> =>
  Effect.gen(function* () {
    const windowSecs = parseRateLimitSetting(env.RATE_LIMIT_WINDOW_SECS ?? '60')
    const testNow =
      env.ENVIRONMENT !== 'production' && isNonEmptyText(env.RATE_LIMIT_TEST_NOW_MS)
        ? Number(env.RATE_LIMIT_TEST_NOW_MS)
        : Number.NaN
    const nowMs = Number.isFinite(testNow) ? testNow : currentEpochMilliseconds()
    const now = Math.floor(nowMs / MILLISECONDS_PER_SECOND)

    const authHeader = request.headers.get('Authorization')
    const bearerPrefix = 'Bearer '
    const token = authHeader?.startsWith(bearerPrefix) === true ? authHeader.slice(bearerPrefix.length) : undefined
    const hasBearer = Predicate.isNotNullish(token)
    const tokenKey = hasBearer
      ? (oauthGrantKey(token) ??
        (yield* Effect.promise(async () => sha256Hex(new TextEncoder().encode(token), RATE_LIMIT_DIGEST_PREFIX_BYTES))))
      : undefined
    const key = hasBearer ? `tok:${tokenKey ?? ''}` : `ip:${request.headers.get('CF-Connecting-IP') ?? '127.0.0.1'}`
    const limit = parseRateLimitSetting(
      hasBearer ? (env.RATE_LIMIT_API_MAX ?? '600') : (env.RATE_LIMIT_AUTH_MAX ?? '300'),
    )

    // PROJ-430: a limiter error or stall is an outage, not a client problem.
    return yield* incrementCounter(env, key, { windowSecs, nowSecs: now }).pipe(
      Effect.map(({ count, slot }) => {
        const windowRemaining = slot + windowSecs - now
        return count > limit
          ? { retryAfter: windowRemaining > NO_SECONDS_REMAINING ? windowRemaining : windowSecs }
          : undefined
      }),
      Effect.catch((error) => {
        hostDiagnostics.error('rate-limit counter unavailable, failing open', { key, err: String(error) })
        return Effect.undefined
      }),
    )
  })

/**
 * Auth-failure throttling reuses the same counter backend and window math.
 *
 * @param {RequestRateLimitEnv} env The environment used to select the counter backend.
 * @param {string} key The counter key for the request subject.
 * @param {number} windowSecs The length of the active window in seconds.
 * @returns {Effect.Effect<number, unknown>} The updated request count in the active window.
 */
export const bumpRateCounter = (
  env: RequestRateLimitEnv,
  key: string,
  windowSecs: number,
): Effect.Effect<number, unknown> =>
  Effect.map(incrementCounter(env, key, { windowSecs, nowSecs: currentEpochSeconds() }), ({ count }) => count)
