// oxlint-disable-next-line eslint/max-classes-per-file -- These tags model the three successive states of one HTTP boundary.
import { Context } from 'effect'

import type { ApiPrincipal, ApiWorkspace, CoreActor } from '#contracts/api-auth.ts'
import type { ApiEnv } from '#types'

/** Native Worker capabilities supplied by the Worker or OAuth provider for this invocation. */
export class ApiRequest extends Context.Service<
  ApiRequest,
  Readonly<{ request: Request; env: ApiEnv; executionCtx: Pick<ExecutionContext, 'props'> }>
>()('projektor/api/ApiRequest') {}

/** Core-verified principal and the original proof sent with each domain operation. */
export class ApiIdentity extends Context.Service<
  ApiIdentity,
  Readonly<{ actor: CoreActor; principal: typeof ApiPrincipal.Type }>
>()('projektor/api/ApiIdentity') {}

/** Workspace selected at the HTTP boundary and resolved by Core for this principal. */
export class ApiWorkspaceContext extends Context.Service<ApiWorkspaceContext, typeof ApiWorkspace.Type>()(
  'projektor/api/ApiWorkspaceContext',
) {}
