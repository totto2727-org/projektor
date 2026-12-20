import { Context } from 'effect'

import type { ApiServiceCtx } from '#api/services/types.ts'
import type { ApiPrincipal } from '#contracts/api-auth.ts'

export class McpInvocation extends Context.Service<
  McpInvocation,
  Readonly<{
    service: ApiServiceCtx
    scopes: typeof ApiPrincipal.Type.tokenScopes
    url: URL
    denyScope: () => void
  }>
>()('projektor/api/McpInvocation') {}
