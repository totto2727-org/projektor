import { Effect, Predicate } from 'effect'
import { HttpServerResponse } from 'effect/http'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import { safeDecodeURIComponent } from '#contracts/urls.ts'

import { transferCoreBinary } from './core-binary.ts'
import { RequestServices } from './request.ts'
import type { PageFailure } from './request.ts'
import { ScopeError } from './server/errors.ts'

type LogoRoute = Readonly<{ kind: 'share' | 'workspace'; selector: string }>

export const matchLogoRoute = function matchLogoRoute(pathname: string): LogoRoute | undefined {
  const share = /^\/api\/share\/(?<token>[^/]+)\/logo$/u.exec(pathname)
  if (share?.groups) {
    return { kind: 'share', selector: share.groups.token }
  }
  const workspace = /^\/api\/workspaces\/(?<workspace>[^/]+)\/brand\/logo$/u.exec(pathname)
  return workspace?.groups ? { kind: 'workspace', selector: workspace.groups.workspace } : undefined
}

const workspaceLogoPath = (workspaceHint: string): Effect.Effect<string, PageFailure, RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const { selection } = yield* services.scope({ workspaceHint, projectHint: '', requireWorkspace: true })
    if (selection.kind !== 'workspace' && selection.kind !== 'project') {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'Selected workspace is not accessible.')
    }
    return `/workspace-logo?workspaceId=${encodeURIComponent(selection.workspace.id)}`
  })

export const downloadLogo = function downloadLogo(
  request: Request,
  route: LogoRoute,
): Effect.Effect<HttpServerResponse.HttpServerResponse, PageFailure, RequestServices> {
  return Effect.gen(function* () {
    const selector = safeDecodeURIComponent(route.selector)
    if (Predicate.isNullish(selector)) {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'Invalid logo address.')
    }
    const path =
      route.kind === 'share' ? `/share-logo/${encodeURIComponent(selector)}` : yield* workspaceLogoPath(selector)
    const object = yield* transferCoreBinary(path, { method: request.method })
    const headers = {
      'content-type': object.headers.get('content-type') ?? 'application/octet-stream',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    }
    return request.method === 'HEAD'
      ? HttpServerResponse.empty({ status: object.status, headers })
      : HttpServerResponse.fromWeb(new Response(object.body, { headers }))
  })
}
