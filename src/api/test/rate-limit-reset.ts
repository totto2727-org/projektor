import { rateLimiterObjectName } from '#api/middleware/rate-limit.ts'
import { currentEpochMilliseconds, currentEpochSeconds, MILLISECONDS_PER_SECOND } from '#contracts/time.ts'
import { runIndexedInOrder, waitMilliseconds } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'

/**
 * Start every rate-limit counter afresh (PROJ-867).
 *
 * Counters live in RateLimiter Durable Objects, one per key, held in memory, so there is
 * no table to wipe. Instead this moves the test env to a new RATE_LIMIT_TEST_EPOCH, which
 * the limiter folds into every object name outside production — the next request lands
 * in a brand-new object with a zero count. The D1 table is still cleared for the
 * deprecated no-binding fallback path (PROJ-924).
 */
export const resetRateLimits = async function resetRateLimits(): Promise<void> {
  // oxlint-disable-next-line rules/no-raw-crypto -- Each native fixture needs a fresh identifier to isolate its Durable Object counters.
  env.RATE_LIMIT_TEST_EPOCH = crypto.randomUUID()
  await env.DB.prepare('DELETE FROM rate_limit').run()
}

/**
 * Put a limiter key at `count` hits in the current fixed window, as if `count` requests had
 * already been made. Goes straight to the key's RateLimiter object, so it exercises the
 * same counter the middleware uses.
 *
 * PROJ-637: the window is fixed, so seeding in the last moments of one window and sending
 * the request in the next silently clears the cap. Wait out the tail of the window first.
 *
 * @param {string} key - The key for the limiter counter.
 * @param {number} count - The number of hits to add.
 * @param {number} windowSecs - The length of the rate-limit window in seconds.
 */
export const seedRateLimitCounter = async function seedRateLimitCounter(
  key: string,
  count: number,
  windowSecs = 60,
): Promise<void> {
  const windowMs = windowSecs * MILLISECONDS_PER_SECOND
  const intoWindow = currentEpochMilliseconds() % windowMs
  const HEADROOM_MS = 5000
  const WINDOW_ROLLOVER_MARGIN_MS = 50
  if (intoWindow > windowMs - HEADROOM_MS) {
    await waitMilliseconds(windowMs - intoWindow + WINDOW_ROLLOVER_MARGIN_MS)
  }
  const ns = env.RATE_LIMITER
  if (!ns) {
    // oxlint-disable-next-line rules/require-tagged-error -- A missing test binding is a fixture setup failure, not an application error.
    throw new Error('RATE_LIMITER binding missing from vite.config.ts')
  }
  const stub = ns.get(ns.idFromName(rateLimiterObjectName(env, key)))
  const nowSecs = currentEpochSeconds()
  await runIndexedInOrder(Math.ceil(count), async () => {
    await stub.increment(windowSecs, nowSecs)
  })
}
