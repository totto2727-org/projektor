import { Effect, Predicate, String } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'

import { ApiIdentity, ApiRequest, ApiWorkspaceContext } from '#api/http/request.ts'
import { ApiWorkspace } from '#contracts/api-auth.ts'
import type { CoreActor } from '#contracts/api-auth.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { safeDecodeURIComponent } from '#contracts/urls.ts'
import type { ApiEnv } from '#types'

export const subdomainRoutingEnabled = function subdomainRoutingEnabled(value: string | undefined): boolean {
  return ['true', '1', 'yes'].includes(value?.trim().toLowerCase() ?? '')
}

export const mcpWorkspaceIdFromPath = function mcpWorkspaceIdFromPath(path: string): string | undefined {
  const encoded = /^\/mcp\/(?<workspaceId>[^/]+)$/u.exec(path)?.groups?.workspaceId
  return Predicate.isNullish(encoded) ? undefined : safeDecodeURIComponent(encoded)
}

type WorkspaceTarget = Readonly<{ kind: 'slug' | 'id'; value: string }>

export const resolveWorkspace = (
  env: ApiEnv,
  actor: CoreActor,
  target: WorkspaceTarget,
): Effect.Effect<typeof ApiWorkspace.Type, CorePublicError> =>
  decodeCoreReply(ApiWorkspace, makeCoreClient(env.CORE).apiResolveWorkspace(actor, target))

const MIN_SUBDOMAIN_LABELS = 3

const warnIfIgnoredSubdomain = (
  { request, env }: ApiRequest['Service'],
  actor: CoreActor,
  routingEnabled: boolean,
): Effect.Effect<void> => {
  if (routingEnabled) {
    return Effect.void
  }
  const hostname = request.headers.get('host')?.split(':')[0]
  if (
    Predicate.isNullish(hostname) ||
    String.isEmpty(hostname) ||
    hostname === 'localhost' ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(hostname)
  ) {
    return Effect.void
  }
  const labels = hostname.split('.')
  if (labels.length < MIN_SUBDOMAIN_LABELS || !labels[0]) {
    return Effect.void
  }
  return resolveWorkspace(env, actor, { kind: 'slug', value: labels[0] }).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        hostDiagnostics.warn(
          'An authorized workspace subdomain was ignored because WORKSPACE_SUBDOMAIN_ROUTING is off; rejecting request',
        )
      }),
    ),
    // This optional diagnostic must not replace the fail-closed missing-target response.
    Effect.ignore,
  )
}

const workspaceIdTarget = (path: string): WorkspaceTarget | undefined => {
  const workspaceId = mcpWorkspaceIdFromPath(path)
  return Predicate.isNullish(workspaceId) || String.isEmpty(workspaceId)
    ? undefined
    : { kind: 'id', value: workspaceId }
}

// Routing chooses a target only. Core resolves membership and scope for every operation.
export const workspaceMiddleware = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  options?: Readonly<{ allowQueryWorkspaceFallback?: boolean }>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  ApiRequest | ApiIdentity | Exclude<R, ApiWorkspaceContext>
> =>
  Effect.gen(function* () {
    const invocation = yield* ApiRequest
    const { request, env } = invocation
    const { actor } = yield* ApiIdentity
    const url = new URL(request.url)
    const routingEnabled = subdomainRoutingEnabled(env.WORKSPACE_SUBDOMAIN_ROUTING)
    const slug =
      request.headers.get('X-Workspace-Slug') ??
      (routingEnabled ? request.headers.get('host')?.split('.')[0] : undefined) ??
      (options?.allowQueryWorkspaceFallback === true && request.method === 'GET'
        ? url.searchParams.get('workspace')
        : undefined)
    const target: WorkspaceTarget | undefined =
      Predicate.isNotNullish(slug) && String.isNonEmpty(slug)
        ? { kind: 'slug', value: slug }
        : workspaceIdTarget(url.pathname)
    if (Predicate.isNullish(target)) {
      yield* warnIfIgnoredSubdomain(invocation, actor, routingEnabled)
      return HttpServerResponse.jsonUnsafe(
        {
          error: routingEnabled
            ? 'Workspace not specified'
            : 'Workspace not specified: missing X-Workspace-Slug header',
        },
        { status: HTTP_BAD_REQUEST },
      )
    }
    return yield* resolveWorkspace(env, actor, target).pipe(
      Effect.matchEffect({
        onFailure: ({ status, message }) =>
          Effect.succeed(HttpServerResponse.jsonUnsafe({ error: message }, { status })),
        onSuccess: (workspace) =>
          handler.pipe(
            // oxlint-disable-next-line rules/no-effect-provide -- Expose the workspace selected and authorized by Core for this request only.
            Effect.provideService(ApiWorkspaceContext, workspace),
          ),
      }),
    )
  })
