import { Effect, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import type { ServiceCtx } from '#commands/types.ts'
import { exportWiki } from '#commands/wiki-export.ts'
import { getWorkspaceLogoObject, uploadWorkspaceLogo } from '#commands/workspaces.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_FORBIDDEN, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { resolveCoreServiceCtx } from '#core/authorization.ts'
import { coreFailure, CorePublicError } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { fileWorkspaceId, limitLogoUpload, logoResponse, readFileActor, readFileForm } from '#core/files.ts'
import type { BrowserAuthServices } from '#services/authentication.ts'

const workspaceLogoResponse = Effect.fn('workspaceLogoResponse')(function* (
  ctx: ServiceCtx,
  request: Request,
): Effect.fn.Return<Response, unknown, SecureRandom.SecureRandom> {
  if (request.method === 'POST') {
    if (ctx.role !== 'owner' && ctx.role !== 'admin') {
      return yield* Effect.fail(coreFailure(HTTP_FORBIDDEN, 'Forbidden'))
    }
    const { file } = yield* readFileForm(request)
    const uploaded = yield* uploadWorkspaceLogo(ctx, file)
    return Response.json(uploaded, { status: 201 })
  }
  const object = yield* Effect.tryPromise({ try: async () => getWorkspaceLogoObject(ctx), catch: identity })
  if (!object) {
    return yield* Effect.fail(coreFailure(HTTP_NOT_FOUND, 'No logo set'))
  }
  return yield* Effect.tryPromise({
    try: async () => logoResponse(request, object, 'public, max-age=300'),
    catch: identity,
  })
})

const apiBinaryErrorResponse = function apiBinaryErrorResponse(error: unknown): Response {
  const mapped = publicDomainFailure(error)
  const problem =
    mapped instanceof CorePublicError
      ? mapped
      : coreFailure(HTTP_INTERNAL_SERVER_ERROR, 'An unexpected error occurred.')
  if (!(mapped instanceof CorePublicError)) {
    hostDiagnostics.error('[core]', { operation: 'workspaceLogo', occurrenceId: problem.occurrenceId, error })
  }
  return Response.json(
    {
      error: problem.kind === 'validation' ? (problem.details ?? problem.message) : problem.message,
      ...(problem.kind === 'validation' ? undefined : problem.details),
    },
    { status: problem.status },
  )
}

/**
 * Binary branding and wiki exports use fetch. JSON operations remain named RPC.
 *
 * @param {Request} request The internal fetch request with its actor header and workspace selector.
 * @param {CoreEnvironment} env The private Core bindings for authorization and file storage.
 * @returns {Effect.Effect<Response | undefined, never, BrowserAuthServices>} The file response or public error. An unrelated path yields undefined.
 */
export const handleApiBinaryRequest = function handleApiBinaryRequest(
  request: Request,
  env: CoreEnvironment,
): Effect.Effect<Response | undefined, never, BrowserAuthServices> {
  const url = new URL(request.url)
  if (url.pathname !== '/workspace-logo' && url.pathname !== '/wiki-export') {
    return Effect.succeed(undefined)
  }
  return Effect.gen(function* () {
    const methods = url.pathname === '/wiki-export' ? ['GET'] : ['GET', 'POST', 'HEAD']
    if (!methods.includes(request.method)) {
      return new Response(undefined, { status: 405 })
    }
    const actor = readFileActor(request)
    const workspaceId = fileWorkspaceId(url)
    const requiredCapability = request.method === 'POST' ? 'write' : 'read'
    const ctx = yield* resolveCoreServiceCtx(actor, { workspaceId, requiredCapability }, env)
    if (url.pathname === '/wiki-export') {
      const { filename, stream } = yield* Effect.tryPromise({
        try: async () =>
          exportWiki(ctx, {
            scope: url.searchParams.get('scope') ?? undefined,
            projectId: url.searchParams.get('projectId') ?? undefined,
            pageId: url.searchParams.get('pageId') ?? undefined,
          }),
        catch: identity,
      })
      return new Response(stream, {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${filename.replaceAll(/[\r\n"\\]/gu, '_')}"`,
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    const logo = workspaceLogoResponse(ctx, request)
    return yield* request.method === 'POST' ? limitLogoUpload(logo) : logo
  }).pipe(Effect.catchDefect(Effect.fail), Effect.match({ onSuccess: identity, onFailure: apiBinaryErrorResponse }))
}
