import { Effect, Struct, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'

import type { ServiceCtx } from '#commands/types.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import { requireCoreCapability, resolveCorePrincipal, resolveCoreServiceCtx } from '#core/authorization.ts'
import type { CoreActor } from '#core/authorization.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreReply } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'

type ApiOperation = keyof typeof ApiResults
type Capability = 'read' | 'write'
type WorkspaceArguments<Args extends unknown[]> = [actor: CoreActor, workspaceId: string, ...args: Args]
type Operation<Args extends unknown[], R> = (...args: Args) => CoreReply<R>

interface DomainRegistration<Args extends unknown[]> {
  bind: <R>(envSource: Effect.Effect<CoreEnvironment, never, R>) => Operation<Args, R>
}

type RegistrationEntry<Name extends ApiOperation, Args extends unknown[]> = Readonly<[Name, DomainRegistration<Args>]>

interface BindRegistration<R> extends Struct.Lambda {
  <Args extends unknown[]>(registration: DomainRegistration<Args>): Operation<Args, R>
  '~lambda.out': this['~lambda.in'] extends DomainRegistration<infer Args> ? Operation<Args, R> : never
}

export type BoundDomainHandlers<R, Registrations> = {
  [Name in keyof Registrations]: Struct.Apply<BindRegistration<R>, Registrations[Name]>
}

export const bindDomainHandlers = function bindDomainHandlers<
  R,
  Registrations extends Record<string, DomainRegistration<never[]>>,
>(
  registrations: Registrations,
  envSource: Effect.Effect<CoreEnvironment, never, R>,
): BoundDomainHandlers<R, Registrations> {
  return Struct.map(
    registrations,
    Struct.lambda<BindRegistration<R>>((registration) => registration.bind(envSource)),
  )
}

interface WorkspaceInvocation {
  actor: CoreActor
  workspaceId: string
  capability: Capability
}

const resolveWorkspace = (
  env: CoreEnvironment,
  { actor, workspaceId, capability }: WorkspaceInvocation,
): Effect.Effect<ServiceCtx, unknown> =>
  resolveCoreServiceCtx(actor, { workspaceId, requiredCapability: capability }, env)

export const effectOperation = function effectOperation<Name extends ApiOperation, Args extends unknown[], A>(
  name: Name,
  capability: Capability,
  command: (ctx: ServiceCtx, ...args: Args) => Effect.Effect<A, unknown>,
): RegistrationEntry<Name, WorkspaceArguments<Args>> {
  return [
    name,
    {
      bind:
        (envSource) =>
        (actor, workspaceId, ...args) =>
          coreReply(
            name,
            ApiResults[name],
            Effect.gen(function* () {
              const env = yield* envSource
              const ctx = yield* resolveWorkspace(env, { actor, workspaceId, capability })
              return yield* command(ctx, ...args)
            }).pipe(Effect.catchDefect(Effect.fail), Effect.mapError(publicDomainFailure)),
          ),
    },
  ]
}

export const operation = function operation<Name extends ApiOperation, Args extends unknown[], A>(
  name: Name,
  capability: Capability,
  command: (ctx: ServiceCtx, ...args: Args) => Promise<A>,
): RegistrationEntry<Name, WorkspaceArguments<Args>> {
  return effectOperation(name, capability, (ctx, ...args: Args) =>
    Effect.tryPromise({
      try: async () => command(ctx, ...args),
      catch: identity,
    }),
  )
}

export const cryptoOperation = function cryptoOperation<Name extends ApiOperation, Args extends unknown[], A>(
  name: Name,
  capability: Capability,
  command: (ctx: ServiceCtx, ...args: Args) => Effect.Effect<A, unknown, SecureRandom.SecureRandom>,
): RegistrationEntry<Name, WorkspaceArguments<Args>> {
  return effectOperation(name, capability, (ctx, ...args: Args) =>
    command(ctx, ...args).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  )
}

type PersonalOperations = 'apiListConnectorGrants' | 'apiRevokeConnectorGrant' | 'apiCreateToken' | 'apiRevokeToken'

export const personalCredential = function personalCredential<
  Name extends PersonalOperations,
  Args extends unknown[],
  A,
>(
  name: Name,
  capability: Capability,
  command: (env: CoreEnvironment, ctx: ServiceCtx, ...args: Args) => Promise<A> | Effect.Effect<A, unknown>,
): RegistrationEntry<Name, WorkspaceArguments<Args>> {
  return [
    name,
    {
      bind:
        (envSource) =>
        (actor, workspaceId, ...args) =>
          coreReply(
            name,
            ApiResults[name],
            Effect.gen(function* () {
              const env = yield* envSource
              const ctx = yield* resolveWorkspace(env, { actor, workspaceId, capability })
              if (ctx.auth?.kind !== 'human' || (ctx.auth.method !== 'access' && ctx.auth.method !== 'dev')) {
                return yield* Effect.fail(
                  coreFailure(HTTP_FORBIDDEN, 'Personal credentials require a signed-in browser session'),
                )
              }
              const result = command(env, ctx, ...args)
              return Effect.isEffect(result)
                ? yield* result
                : yield* Effect.tryPromise({ try: async () => result, catch: identity })
            }).pipe(Effect.catchDefect(Effect.fail), Effect.mapError(publicDomainFailure)),
          ),
    },
  ]
}

type GlobalReadOperations = 'apiListPlaybooks' | 'apiGetPlaybook' | 'apiGetWorkflow'

export const globalRead = function globalRead<Name extends GlobalReadOperations, Args extends unknown[], A>(
  name: Name,
  command: (...args: Args) => A | Promise<A>,
): RegistrationEntry<Name, [actor: CoreActor, ...args: Args]> {
  return [
    name,
    {
      bind:
        (envSource) =>
        (actor, ...args) =>
          coreReply(
            name,
            ApiResults[name],
            Effect.gen(function* () {
              const env = yield* envSource
              const principal = yield* resolveCorePrincipal(actor, env)
              requireCoreCapability(principal, 'read')
              return yield* Effect.tryPromise({ try: async () => command(...args), catch: identity })
            }).pipe(Effect.catchDefect(Effect.fail), Effect.mapError(publicDomainFailure)),
          ),
    },
  ]
}
