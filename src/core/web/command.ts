import { Effect } from 'effect'

import type { ServiceCtx } from '#commands/types.ts'
import { isInteractiveBrowserSession } from '#contracts/api-auth.ts'
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_TOO_MANY_REQUESTS } from '#contracts/http-status.ts'
import { assertSameOriginMutation } from '#contracts/mutation.ts'
import { requireDataWorkspace } from '#contracts/web-data.ts'
import { coreFailure } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import type { BrowserAuthServices } from '#services/authentication.ts'
import { checkRateLimit } from '#services/request-rate-limit.ts'

import { loadBrowserScope, nativeRequest, publicWebFailure } from './authentication.ts'
import { decodeBrowserCommand } from './command-contract.ts'
import type { BrowserCommand } from './command-contract.ts'

export const browserEffectCommand = function browserEffectCommand<A, R>(
  env: CoreEnvironment,
  input: BrowserCommand,
  operation: (ctx: ServiceCtx) => Effect.Effect<A, unknown, R>,
): Effect.Effect<A, unknown, R | BrowserAuthServices> {
  return Effect.gen(function* () {
    const proof = yield* decodeBrowserCommand(input).pipe(
      Effect.mapError(() => coreFailure(HTTP_BAD_REQUEST, 'Invalid browser command.')),
    )
    const request = nativeRequest(proof.request)
    yield* Effect.try({
      catch: publicWebFailure,
      try: () => {
        assertSameOriginMutation(request)
      },
    })
    const scope = yield* loadBrowserScope(env, proof.request, {
      workspaceHint: proof.workspaceSlug,
      projectHint: proof.projectId ?? '',
      requireWorkspace: true,
    })
    const workspace = yield* Effect.try({ catch: publicWebFailure, try: () => requireDataWorkspace(scope) })
    if (workspace.slug !== proof.workspaceSlug) {
      return yield* coreFailure(HTTP_FORBIDDEN, 'Selected workspace is not accessible.')
    }
    const { auth } = scope
    if (!isInteractiveBrowserSession(auth)) {
      return yield* coreFailure(HTTP_FORBIDDEN, 'An interactive browser session is required.')
    }
    const limited = yield* Effect.tryPromise({
      catch: publicDomainFailure,
      try: async () => checkRateLimit(request, env),
    })
    if (limited) {
      return yield* coreFailure(HTTP_TOO_MANY_REQUESTS, 'Too many requests', { retryAfter: limited.retryAfter })
    }
    const ctx: ServiceCtx = {
      db: env.DB,
      kv: env.KV,
      r2: env.R2,
      workspaceId: workspace.id,
      userId: scope.user.id,
      role: workspace.role,
      authKind: 'human',
      auth,
      workspaceHub: env.WORKSPACE_HUB,
    }
    return yield* Effect.suspend(() => operation(ctx)).pipe(
      Effect.catchDefect(Effect.fail),
      Effect.mapError(publicDomainFailure),
    )
  })
}

/**
 * Proof and selectors cross the binding. Storage capabilities are constructed only in Core.
 *
 * @param {CoreEnvironment} env The private Core bindings for the request.
 * @param {BrowserCommand} input The browser request proof and workspace and project selectors.
 * @param {(ctx: ServiceCtx) => Promise<A>} operation The command that receives the authorized workspace context.
 * @returns {Effect.Effect<A, unknown, BrowserAuthServices>} An effect that applies the request checks and runs the command.
 */
export const browserCommand = function browserCommand<A>(
  env: CoreEnvironment,
  input: BrowserCommand,
  operation: (ctx: ServiceCtx) => Promise<A>,
): Effect.Effect<A, unknown, BrowserAuthServices> {
  return browserEffectCommand(env, input, (ctx) => Effect.promise(async () => operation(ctx)))
}
