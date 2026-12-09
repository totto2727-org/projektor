import type { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import type { Types } from 'effect'
import { Data, Effect, Number, Predicate, identity } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

class OAuthPurgeError extends Data.TaggedError('OAuthPurgeError')<{ message: string }> {}

interface PurgePageResult {
  grantsChecked: number
  grantsPurged: number
  tokensChecked: number
  tokensPurged: number
  done: boolean
  kvCalls: number
  nextPhase: Phase
  phase: Phase
}

export const OAUTH_PURGE_STATE_KEY = 'cron:oauth-purge:continuation:v1'
const PAGE_SIZE = 200
const KV_CALL_BUDGET = 800

type Phase = 'grants' | 'tokens'
interface Continuation {
  phase: Phase
  cursor?: string
}
interface OAuthEnvironment {
  OAUTH_KV: KVNamespace
}
type PurgeProvider = Pick<OAuthProvider<OAuthEnvironment>, 'purgeExpiredData'>

const continuation = function continuation(value: unknown): Effect.Effect<Continuation, OAuthPurgeError> {
  if (Predicate.isNullish(value)) {
    return Effect.succeed({ phase: 'grants' })
  }
  if (Predicate.isObjectOrArray(value)) {
    const phase: unknown = Reflect.get(value, 'phase')
    const cursor: unknown = Reflect.get(value, 'cursor')
    if ((phase === 'grants' || phase === 'tokens') && (Predicate.isNullish(cursor) || Predicate.isString(cursor))) {
      return Effect.succeed(isNonEmptyText(cursor) ? { phase, cursor } : { phase })
    }
  }
  return Effect.fail(new OAuthPurgeError({ message: 'Invalid OAuth purge continuation' }))
}

/**
 * Sweep one public KV page with the official provider's expiration and revocation logic.
 * The SDK sees a finite page view, while the real namespace cursor is committed only
 * after every item succeeds. Nested grant-token revocation keeps its real pagination.
 *
 * @param {OAuthEnvironment & { KV: KVNamespace }} env The OAuth namespace and the maintenance KV namespace that stores its continuation.
 * @param {PurgeProvider} provider The official OAuth provider that applies expiration and revocation.
 * @returns {ReturnType<typeof purgeOAuthPage>} The purge counts, phase, completion flag, and number of KV calls.
 */
export const purgeOAuthPage = Effect.fn('purgeOAuthPage')(function* (
  env: OAuthEnvironment & { KV: KVNamespace },
  provider: PurgeProvider,
): Effect.fn.Return<Types.Simplify<PurgePageResult>, unknown> {
  const previous = yield* continuation(
    yield* Effect.tryPromise({
      catch: identity,
      try: async () => env.KV.get(OAUTH_PURGE_STATE_KEY, 'json'),
    }),
  )
  const prefix = previous.phase === 'grants' ? 'grant:' : 'token:'
  const scan: { calls: number; page?: { complete: boolean; cursor?: string } } = { calls: 0 }
  const spend = (): void => {
    scan.calls = Number.increment(scan.calls)
    if (scan.calls > KV_CALL_BUDGET) {
      throw new OAuthPurgeError({ message: 'OAuth purge KV call budget exhausted' })
    }
  }
  const list = async <Metadata = unknown>(
    options?: KVNamespaceListOptions,
  ): Promise<KVNamespaceListResult<Metadata>> => {
    spend()
    if (options?.prefix !== prefix) {
      return env.OAUTH_KV.list<Metadata>(options)
    }
    if (scan.page) {
      throw new OAuthPurgeError({ message: 'OAuth purge attempted more than one scan page' })
    }
    const page = await env.OAUTH_KV.list<Metadata>({
      ...options,
      limit: PAGE_SIZE,
      ...(isNonEmptyText(previous.cursor) ? { cursor: previous.cursor } : undefined),
    })
    scan.page = page.list_complete ? { complete: true } : { complete: false, cursor: page.cursor }
    // This adapter exposes exactly the selected page, not the entire namespace.
    return fieldsInOrder([
      ['keys', page.keys],
      ['cacheStatus', page.cacheStatus],
      ['list_complete', true],
    ])
  }
  const oauth = new Proxy(env.OAUTH_KV, {
    get(target, key, receiver): unknown {
      if (key === 'list') {
        return list
      }
      const value: unknown = Reflect.get(target, key, receiver)
      if (!Predicate.isFunction(value)) {
        return value
      }
      return async (...args: unknown[]): Promise<unknown> => {
        spend()
        return await Reflect.apply(value, target, args)
      }
    },
  })
  const result = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      provider.purgeExpiredData(
        { OAUTH_KV: oauth },
        {
          batchSize: PAGE_SIZE,
          purgeExpiredGrants: previous.phase === 'grants',
          purgeOrphanedGrants: previous.phase === 'grants',
          purgeOrphanedTokens: previous.phase === 'tokens',
        },
      ),
  })
  const scanned = scan.page
  if (!scanned) {
    return yield* Effect.fail(new OAuthPurgeError({ message: 'OAuth purge did not scan its selected page' }))
  }
  if (!scanned.complete && !isNonEmptyText(scanned.cursor)) {
    return yield* Effect.fail(new OAuthPurgeError({ message: 'OAuth purge returned no continuation cursor' }))
  }
  const next: Continuation = scanned.complete
    ? { phase: previous.phase === 'grants' ? 'tokens' : 'grants' }
    : { phase: previous.phase, cursor: scanned.cursor }
  yield* Effect.tryPromise({
    catch: identity,
    try: async () => env.KV.put(OAUTH_PURGE_STATE_KEY, JSON.stringify(next)),
  })
  return {
    ...result,
    ...fieldsInOrder([
      ['done', previous.phase === 'tokens' && scanned.complete],
      ['phase', previous.phase],
      ['nextPhase', next.phase],
      ['kvCalls', scan.calls],
    ]),
  }
})
