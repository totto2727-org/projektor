import { Effect, Predicate, Result, Schema, pipe } from 'effect'
import { makeCoreClient } from 'projektor/core-client'

import { ApiIdentity, ApiRequest, ApiWorkspaceContext } from '#api/http/request.ts'
import type { WorkspaceInput } from '#api/http/route.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { CoreActor } from '#core/authorization.ts'
import type { CoreRpcShape } from '#core/contract.ts'
import type { AuthInfo, Role } from '#types'

/** Adapter context contains identity hints for presentation, never storage or domain authority. */
export type ApiServiceCtx = Readonly<{
  core: CoreRpcShape
  actor: CoreActor
  workspaceId: string
  userId: string
  role?: Role
  authKind?: 'human' | 'agent'
  auth?: AuthInfo
}>

const RoleSchema = Schema.UndefinedOr(Schema.Literals(['owner', 'admin', 'member', 'viewer']))
const decodeRole = Schema.decodeUnknownResult(RoleSchema)

export const serviceContext = function serviceContext({
  env,
  identity: { actor, principal },
  workspace,
}: Pick<WorkspaceInput, 'env' | 'identity' | 'workspace'>): ApiServiceCtx {
  const { scopes } = principal.auth
  return fieldsInOrder([
    ['core', makeCoreClient(env.CORE)],
    ['actor', actor],
    ['workspaceId', workspace.id],
    ['userId', principal.user.id],
    ['role', pipe(workspace.role, decodeRole, Result.getOrThrow)],
    ['authKind', principal.auth.kind],
    ['auth', { ...principal.auth, scopes: Predicate.isNullish(scopes) ? undefined : [...scopes] }],
  ])
}

export const apiServiceContext = Effect.gen(function* () {
  const { env } = yield* ApiRequest
  const identity = yield* ApiIdentity
  const workspace = yield* ApiWorkspaceContext
  return serviceContext({ env, identity, workspace })
})

/** Keep arguments tied to the named native operation without importing its implementation. */
export type ApiOperationArgs<T> = T extends (actor: CoreActor, workspaceId: string, ...args: infer Args) => unknown
  ? Args
  : never
