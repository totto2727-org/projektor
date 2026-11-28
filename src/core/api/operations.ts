import type { Types } from 'effect'
import { Effect, Schema } from 'effect'

import type { CoreReply } from '#core/contract.ts'
import { coreReply } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'

import { makeApiDomainHandlers } from './domain-operations.ts'
import { makeApiIdentityHandlers } from './identity-operations.ts'
import { runMaintenance } from './maintenance.ts'
import { makeApiPublicHandlers } from './public-operations.ts'
import { makeApiRateLimitHandlers } from './rate-limit.ts'

type ApiHandlerGroups<R> = ReturnType<typeof makeApiIdentityHandlers<R>> &
  ReturnType<typeof makeApiDomainHandlers<R>> &
  ReturnType<typeof makeApiPublicHandlers<R>> &
  ReturnType<typeof makeApiRateLimitHandlers<R>> & { apiMaintenance: () => CoreReply<R> }

/**
 * Compose the named API operation families.
 *
 * @param {Effect.Effect<CoreEnvironment, never, R>} envSource Effect that provides Core bindings to each operation.
 * @returns {ReturnType<typeof makeApiCoreHandlers>} The named identity, domain, public, rate limit and maintenance handlers.
 */
export const makeApiCoreHandlers = function makeApiCoreHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<ApiHandlerGroups<R>> {
  return {
    ...makeApiIdentityHandlers(envSource),
    ...makeApiDomainHandlers(envSource),
    ...makeApiPublicHandlers(envSource),
    ...makeApiRateLimitHandlers(envSource),
    apiMaintenance: (): CoreReply<R> =>
      coreReply(
        'apiMaintenance',
        Schema.Null,
        Effect.flatMap(envSource, (env) =>
          // oxlint-disable-next-line unicorn/no-null -- The maintenance RPC encodes success with Schema.Null.
          runMaintenance(env).pipe(Effect.mapError(publicDomainFailure), Effect.as(null)),
        ),
      ),
  }
}
export type ApiCoreRpcShape = ReturnType<typeof makeApiCoreHandlers<never>>
