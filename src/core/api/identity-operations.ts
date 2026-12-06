import type { Types } from 'effect'
import { Effect, Schema, Predicate, Result, identity } from 'effect'

import { listProjectsAcrossWorkspaces } from '#commands/projects.ts'
import { createUserToken, deleteUserToken, getUserWorkspaces } from '#commands/user-tokens.ts'
import { initializeWorkspace, listWorkspaces } from '#commands/workspaces.ts'
import { ApiDevelopmentBootstrap, ApiPrincipal } from '#contracts/api-auth.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { requireCoreCapability, resolveCorePrincipal, resolveCoreServiceCtx } from '#core/authorization.ts'
import type { CoreActor, CorePrincipal } from '#core/authorization.ts'
import type { CoreReply } from '#core/contract.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import type { BrowserAuthServices } from '#services/authentication.ts'

import { bootstrapDevelopment } from './bootstrap.ts'

interface IdentityHandlers<R> {
  apiBootstrap: (provided: string | undefined, requestUrl: string) => CoreReply<R | CorePlatformServices>
  apiAuthenticate: (actor: CoreActor) => CoreReply<R | CorePlatformServices>
  apiResolveWorkspace: (
    actor: CoreActor,
    target: { kind: 'slug' | 'id'; value: string },
  ) => CoreReply<R | CorePlatformServices>
  apiListWorkspaces: (actor: CoreActor) => CoreReply<R | CorePlatformServices>
  apiUserBootstrap: (actor: CoreActor) => CoreReply<R | CorePlatformServices>
  apiListProjects: (actor: CoreActor, includeArchived: boolean) => CoreReply<R | CorePlatformServices>
  apiCreateWorkspace: (actor: CoreActor, input: unknown) => CoreReply<R | CorePlatformServices>
  apiCreateUserToken: (actor: CoreActor, input: unknown) => CoreReply<R | CorePlatformServices>
  apiDeleteUserToken: (actor: CoreActor, id: string) => CoreReply<R | CorePlatformServices>
}

const User = Schema.Struct(
  fieldsInOrder([
    ['id', Schema.String],
    ['email', Schema.String],
    ['name', Schema.String],
  ]),
)
const Workspace = Schema.Struct(
  fieldsInOrder([
    ['id', Schema.String],
    ['name', Schema.String],
    ['slug', Schema.String],
    ['role', Schema.String],
  ]),
)
const Workspaces = Schema.Array(Workspace)
const WorkspaceTarget = Schema.Struct({ kind: Schema.Literals(['slug', 'id']), value: Schema.String })
const decodeWorkspaceTarget = Schema.decodeUnknownResult(WorkspaceTarget)

const resolveUser = function resolveUser(
  actor: CoreActor,
  env: CoreEnvironment,
  capability: 'read' | 'write',
): Effect.Effect<CorePrincipal, unknown, BrowserAuthServices> {
  return resolveCorePrincipal(actor, env).pipe(
    Effect.tap((principal) => {
      requireCoreCapability(principal, capability)
      return Effect.void
    }),
  )
}

const requireInteractive = function requireInteractive(auth: { method: string; kind: string }): void {
  if (auth.kind !== 'human' || (auth.method !== 'access' && auth.method !== 'dev')) {
    throw coreFailure(HTTP_FORBIDDEN, 'Personal credentials require a signed-in browser session')
  }
}

const resolveWorkspace = Effect.fn('resolveWorkspace')(function* (
  env: CoreEnvironment,
  actor: CoreActor,
  target: typeof WorkspaceTarget.Type,
): Effect.fn.Return<typeof Workspace.Type, unknown, BrowserAuthServices> {
  yield* resolveUser(actor, env, 'read')
  const input = Result.getOrThrow(decodeWorkspaceTarget(target))
  const row = yield* Effect.tryPromise({
    try: async () =>
      (input.kind === 'id'
        ? env.DB.prepare('SELECT id, name, slug FROM workspaces WHERE id = ?')
        : env.DB.prepare('SELECT id, name, slug FROM workspaces WHERE slug = ?')
      )
        .bind(input.value)
        .first<{ id: string; name: string; slug: string }>(),
    catch: identity,
  })
  if (!row) {
    return yield* Effect.fail(coreFailure(HTTP_NOT_FOUND, 'Workspace not found'))
  }
  const ctx = yield* resolveCoreServiceCtx(actor, { workspaceId: row.id, requiredCapability: 'read' }, env)
  return { ...row, role: ctx.role ?? 'viewer' }
})

const mintPersonalToken = Effect.fn('mintPersonalToken')(function* (
  env: CoreEnvironment,
  actor: CoreActor,
  input: unknown,
) {
  const principal = yield* resolveUser(actor, env, 'write')
  requireInteractive(principal.auth)
  return yield* createUserToken({ db: env.DB, userId: principal.user.id }, input)
})

const loadUserBootstrap = Effect.fn('loadUserBootstrap')(function* (
  env: CoreEnvironment,
  actor: CoreActor,
): Effect.fn.Return<
  { user: typeof User.Type; workspaces: Awaited<ReturnType<typeof getUserWorkspaces>> },
  unknown,
  BrowserAuthServices
> {
  const principal = yield* resolveUser(actor, env, 'read')
  const memberships = yield* Effect.tryPromise({
    try: async () => getUserWorkspaces({ db: env.DB, userId: principal.user.id }),
    catch: identity,
  })
  const workspaces = Predicate.isNotNullish(principal.tokenWorkspaceId)
    ? memberships.filter((workspace) => workspace.id === principal.tokenWorkspaceId)
    : memberships
  return { user: principal.user, workspaces }
})

const revokePersonalToken = Effect.fn('revokePersonalToken')(function* (
  env: CoreEnvironment,
  actor: CoreActor,
  id: string,
): Effect.fn.Return<Awaited<ReturnType<typeof deleteUserToken>>, unknown, BrowserAuthServices> {
  const principal = yield* resolveUser(actor, env, 'write')
  requireInteractive(principal.auth)
  return yield* Effect.tryPromise({
    try: async () => deleteUserToken({ db: env.DB, userId: principal.user.id }, id),
    catch: identity,
  })
})

/**
 * These named methods never accept caller-supplied user IDs or roles.
 *
 * @param {Effect.Effect<CoreEnvironment, never, R>} envSource An effect that resolves the private Core bindings for each call.
 * @returns {ReturnType<typeof makeApiIdentityHandlers>} Named handlers for bootstrap, authentication, workspaces, and personal credentials.
 */
export const makeApiIdentityHandlers = function makeApiIdentityHandlers<R>(
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): Types.Simplify<IdentityHandlers<R>> {
  const attempt = function attempt<A>(
    operation: (env: CoreEnvironment) => Effect.Effect<A, unknown, CorePlatformServices>,
  ): Effect.Effect<A, unknown, R | CorePlatformServices> {
    return Effect.flatMap(envSource, operation).pipe(
      Effect.catchDefect(Effect.fail),
      Effect.mapError(publicDomainFailure),
    )
  }
  return {
    apiBootstrap: (provided: string | undefined, requestUrl: string): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiBootstrap',
        ApiDevelopmentBootstrap,
        Effect.flatMap(envSource, (env) =>
          bootstrapDevelopment(env, provided, requestUrl).pipe(
            Effect.catchDefect(Effect.fail),
            Effect.mapError(publicDomainFailure),
          ),
        ),
      ),
    apiAuthenticate: (actor: CoreActor): CoreReply<R | CorePlatformServices> =>
      coreReply('apiAuthenticate', ApiPrincipal, attempt(resolveCorePrincipal.bind(undefined, actor))),
    apiResolveWorkspace: (
      actor: CoreActor,
      target: { kind: 'slug' | 'id'; value: string },
    ): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiResolveWorkspace',
        Workspace,
        attempt((env) => resolveWorkspace(env, actor, target)),
      ),
    apiListWorkspaces: (actor: CoreActor): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiListWorkspaces',
        ApiResults.apiListWorkspaces,
        Effect.gen(function* () {
          const env = yield* envSource
          const principal = yield* resolveUser(actor, env, 'read')
          return yield* listWorkspaces(env.DB, principal)
        }).pipe(Effect.catchDefect(Effect.fail), Effect.mapError(publicDomainFailure)),
      ),
    apiUserBootstrap: (actor: CoreActor): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiUserBootstrap',
        Schema.Struct({ user: User, workspaces: Workspaces }),
        attempt((env) => loadUserBootstrap(env, actor)),
      ),
    apiListProjects: (actor: CoreActor, includeArchived: boolean): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiListProjects',
        ApiResults.apiListProjects,
        Effect.gen(function* () {
          const env = yield* envSource
          const principal = yield* resolveUser(actor, env, 'read')
          const projects = yield* listProjectsAcrossWorkspaces(principal.user.id, env.DB, includeArchived)
          return Predicate.isNotNullish(principal.tokenWorkspaceId)
            ? projects.filter((project) => project.workspace_id === principal.tokenWorkspaceId)
            : projects
        }).pipe(Effect.catchDefect(Effect.fail), Effect.mapError(publicDomainFailure)),
      ),
    apiCreateWorkspace: (actor: CoreActor, input: unknown): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiCreateWorkspace',
        ApiResults.apiCreateWorkspace,
        Effect.gen(function* () {
          const env = yield* envSource
          const principal = yield* resolveUser(actor, env, 'write')
          if (Predicate.isNotNullish(principal.tokenWorkspaceId)) {
            throw coreFailure(HTTP_FORBIDDEN, 'Workspace-scoped credentials cannot create workspaces')
          }
          const create = initializeWorkspace(env.DB, principal.user.id, input)
          return yield* create
        }).pipe(Effect.catchDefect(Effect.fail), Effect.mapError(publicDomainFailure)),
      ),
    apiCreateUserToken: (actor: CoreActor, input: unknown): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiCreateUserToken',
        ApiResults.apiCreateUserToken,
        Effect.flatMap(envSource, (env) => mintPersonalToken(env, actor, input)).pipe(
          Effect.catchDefect(Effect.fail),
          Effect.mapError(publicDomainFailure),
        ),
      ),
    apiDeleteUserToken: (actor: CoreActor, id: string): CoreReply<R | CorePlatformServices> =>
      coreReply(
        'apiDeleteUserToken',
        ApiResults.apiDeleteUserToken,
        attempt((env) => revokePersonalToken(env, actor, id)),
      ),
  }
}
