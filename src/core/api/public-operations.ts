import { Cause, Effect, Option, identity } from 'effect'

import { visibleProjectIds } from '#commands/access.ts'
import { submitFeedback } from '#commands/feedback.ts'
import { lookupConsentWorkspace } from '#commands/oauth.ts'
import { getSharedIssue } from '#commands/share.ts'
import {
  ApiConsentWorkspace,
  ApiRealtimeSnapshot,
  ApiSharedIssue,
  ApiSubmittedFeedback,
} from '#contracts/api-public.ts'
import { HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { requireCoreCapability, resolveCorePrincipal, resolveCoreServiceCtx } from '#core/authorization.ts'
import type { CoreActor } from '#core/authorization.ts'
import type { CoreReply } from '#core/contract.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'

interface ApiPublicHandlers<R> {
  apiConsentWorkspace: (actor: CoreActor, workspaceId: string) => CoreReply<R | CorePlatformServices>
  apiSubmitFeedback: (token: string, body: unknown, origin?: string) => CoreReply<R | CorePlatformServices>
  apiGetSharedIssue: (token: string) => CoreReply<R | CorePlatformServices>
  apiRealtimeSnapshot: (actor: CoreActor, workspaceId: string) => CoreReply<R | CorePlatformServices>
}

/**
 * Public credentials are resolved here, never treated as preauthenticated adapter IDs.
 *
 * @param {Effect.Effect<CoreEnvironment, never, R>} envSource An effect that resolves the private Core bindings for each call.
 * @returns {ApiPublicHandlers<R>} The named handlers for consent, feedback, shared issues, and realtime access.
 */
export const makeApiPublicHandlers = function makeApiPublicHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): ApiPublicHandlers<R> {
  const attempt = function attempt<A>(
    operation: (env: CoreEnvironment) => Effect.Effect<A, unknown, CorePlatformServices>,
  ): Effect.Effect<A, unknown, R | CorePlatformServices> {
    return Effect.flatMap(envSource, operation).pipe(
      Effect.catchDefect(Effect.fail),
      Effect.mapError(publicDomainFailure),
    )
  }
  return {
    apiConsentWorkspace: (actor: CoreActor, workspaceId: string): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiConsentWorkspace',
        ApiConsentWorkspace,
        attempt((env) =>
          Effect.gen(function* () {
            const principal = yield* resolveCorePrincipal(actor, env)
            requireCoreCapability(principal, 'read')
            if (principal.auth.kind !== 'human' || !['access', 'dev'].includes(principal.auth.method)) {
              throw coreFailure(HTTP_FORBIDDEN, 'Connector authorization requires a signed-in browser session')
            }
            return Option.fromNullishOr(
              yield* Effect.tryPromise({
                try: async () => lookupConsentWorkspace(env.DB, principal.user.id, workspaceId),
                catch: identity,
              }),
            )
          }),
        ),
      ),
    apiSubmitFeedback: (token: string, body: unknown, origin?: string): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiSubmitFeedback',
        ApiSubmittedFeedback,
        Effect.flatMap(envSource, (env) =>
          submitFeedback(env.DB, { token, body, origin }).pipe(
            Effect.catchCause((cause) => Effect.fail(publicDomainFailure(Cause.squash(cause)))),
          ),
        ),
      ),
    apiGetSharedIssue: (token: string): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiGetSharedIssue',
        ApiSharedIssue,
        attempt((env) => Effect.tryPromise({ try: async () => getSharedIssue(env.DB, token), catch: identity })),
      ),
    apiRealtimeSnapshot: (actor: CoreActor, workspaceId: string): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiRealtimeSnapshot',
        ApiRealtimeSnapshot,
        attempt((env) =>
          Effect.gen(function* () {
            const ctx = yield* resolveCoreServiceCtx(actor, { workspaceId, requiredCapability: 'read' }, env)
            return fieldsInOrder([
              ['userId', ctx.userId],
              ['workspaceId', ctx.workspaceId],
              ['role', ctx.role ?? 'viewer'],
              [
                'visibleProjectIds',
                yield* Effect.tryPromise({ try: async () => visibleProjectIds(ctx), catch: identity }),
              ],
            ])
          }),
        ),
      ),
  }
}
