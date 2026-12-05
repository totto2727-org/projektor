import { Effect } from 'effect'

import type { ServiceCtx } from '#commands/types.ts'
import { exportWiki } from '#commands/wiki-export.ts'
import { getWorkspaceLogoObject, uploadWorkspaceLogo } from '#commands/workspaces.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { resolveCoreServiceCtx } from '#core/authorization.ts'
import { coreFailure, CorePublicError } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { fileWorkspaceId, logoResponse, readFileActor, readFileForm } from '#core/files.ts'

const workspaceLogoResponse = async function workspaceLogoResponse(
  ctx: ServiceCtx,
  request: Request,
): Promise<Response> {
  if (request.method === 'POST') {
    const { file } = await readFileForm(request)
    // oxlint-disable-next-line rules/no-effect-runtime-run -- The native logo upload fetch handler awaits storage completion before returning HTTP 201.
    const uploaded = await Effect.runPromise(uploadWorkspaceLogo(ctx, file))
    return Response.json(uploaded, { status: 201 })
  }
  const object = await getWorkspaceLogoObject(ctx)
  if (!object) {
    throw coreFailure(HTTP_NOT_FOUND, 'No logo set')
  }
  return logoResponse(request, object, 'public, max-age=300')
}

/**
 * Binary branding and wiki exports use fetch. JSON operations remain named RPC.
 *
 * @param {Request} request The internal fetch request with its actor header and workspace selector.
 * @param {CoreEnvironment} env The private Core bindings for authorization and file storage.
 * @returns {Promise<Response | undefined>} The file response or public error. An unrelated path resolves to undefined.
 */
export const handleApiBinaryRequest = async function handleApiBinaryRequest(
  request: Request,
  env: CoreEnvironment,
): Promise<Response | undefined> {
  const url = new URL(request.url)
  if (url.pathname !== '/workspace-logo' && url.pathname !== '/wiki-export') {
    return undefined
  }
  try {
    const methods = url.pathname === '/wiki-export' ? ['GET'] : ['GET', 'POST', 'HEAD']
    if (!methods.includes(request.method)) {
      return new Response(undefined, { status: 405 })
    }
    const actor = readFileActor(request)
    const ctx = await resolveCoreServiceCtx(
      actor,
      { workspaceId: fileWorkspaceId(url), requiredCapability: request.method === 'POST' ? 'write' : 'read' },
      env,
    )
    if (url.pathname === '/wiki-export') {
      const { filename, stream } = await exportWiki(ctx, {
        scope: url.searchParams.get('scope') ?? undefined,
        projectId: url.searchParams.get('projectId') ?? undefined,
        pageId: url.searchParams.get('pageId') ?? undefined,
      })
      return new Response(stream, {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${filename.replaceAll(/[\r\n"\\]/gu, '_')}"`,
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    return await workspaceLogoResponse(ctx, request)
  } catch (error) {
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
}
