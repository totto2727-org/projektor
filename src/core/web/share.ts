import { Effect } from 'effect'
import type { Digest } from 'effect/crypto'

import { getSharedIssue } from '#commands/share.ts'
import { SharedIssue } from '#contracts/web-schemas/share.ts'
import { coreReply } from '#core/contract.ts'
import type { CoreReply } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'

interface ShareHandlers<R> {
  webSharedIssue: (token: string) => CoreReply<R | Digest.Digest, typeof SharedIssue>
}

export const makeShareHandlers = <R>(envSource: Effect.Effect<CoreEnvironment, never, R>): ShareHandlers<R> => ({
  webSharedIssue: (token: string) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webSharedIssue',
        SharedIssue,
        getSharedIssue(env.DB, token).pipe(Effect.mapError(publicDomainFailure)),
      ),
    ),
})
