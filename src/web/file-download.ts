import { Effect } from 'effect'
import { HttpServerResponse } from 'effect/http'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'

import { transferCoreBinary } from './core-binary.ts'
import { RequestServices } from './request.ts'
import type { PageFailure } from './request.ts'
import { ScopeError } from './server/errors.ts'

const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const downloadHeaders = function downloadHeaders(contentType: string, filename: string): Record<string, string> {
  const inline = INLINE_TYPES.has(contentType)
  return {
    'content-type': inline ? contentType : 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename.replaceAll(/[\r\n"\\]/gu, '_')}"`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'",
    'cache-control': 'private, no-store',
  }
}

/**
 * Same-origin delivery keeps browser policy here and persistent authorization in Core.
 *
 * @param {Request} request The browser attachment request with its file ID and workspace selector.
 * @returns {Effect.Effect<HttpServerResponse.HttpServerResponse, PageFailure, RequestServices>} An effect that authorizes and returns the attachment or a public route failure.
 */
export const downloadFile = function downloadFile(
  request: Request,
): Effect.Effect<HttpServerResponse.HttpServerResponse, PageFailure, RequestServices> {
  return Effect.gen(function* () {
    const services = yield* RequestServices
    const url = new URL(request.url)
    const groups = /^\/api\/files\/(?<id>[^/]+)$/u.exec(url.pathname)?.groups
    if (!groups) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Not found')
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return HttpServerResponse.empty({
        status: 405,
        headers: { allow: 'GET, HEAD', 'cache-control': 'private, no-store' },
      })
    }
    const workspaceHints = url.searchParams.getAll('workspace')
    const [workspaceHint] = workspaceHints
    if (workspaceHints.some((hint) => hint !== workspaceHint)) {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'Ambiguous workspace parameter.')
    }
    const id = yield* Effect.try({
      catch: () => new ScopeError(HTTP_BAD_REQUEST, 'Invalid attachment identifier.'),
      try: () => decodeURIComponent(groups.id),
    })
    // A download target is not a page selector. Archived owners are not in the active catalog.
    const scope = yield* services.scope({ workspaceHint, projectHint: '', requireWorkspace: true })
    if (scope.selection.kind !== 'workspace' && scope.selection.kind !== 'project') {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'Selected workspace is not accessible.')
    }
    const stored = yield* transferCoreBinary(
      `/files/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(scope.selection.workspace.id)}`,
      { method: request.method },
    )
    const contentType = stored.headers.get('content-type') ?? 'application/octet-stream'
    const filename = yield* Effect.try({
      catch: () => new ScopeError(HTTP_BAD_REQUEST, 'Invalid attachment filename.'),
      try: () => decodeURIComponent(stored.headers.get('x-projektor-filename') ?? 'download'),
    })
    const headers = downloadHeaders(contentType, filename)
    return request.method === 'HEAD'
      ? HttpServerResponse.empty({ status: 200, headers })
      : HttpServerResponse.fromWeb(new Response(stored.body, { headers }))
  }).pipe(
    Effect.catchTags({
      ApiError: (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: error.message },
            {
              status: error.status,
              headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
            },
          ),
        ),
      ScopeError: (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: error.message },
            {
              status: error.status,
              headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
            },
          ),
        ),
    }),
    Effect.map((response) =>
      request.method === 'HEAD'
        ? HttpServerResponse.empty({ status: response.status, headers: response.headers })
        : response,
    ),
  )
}
