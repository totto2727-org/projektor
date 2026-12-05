import { BrowserCrypto } from '@effect/platform-browser'
import { Effect, Predicate, Result, identity } from 'effect'

import { getAttachmentForDownload, storageQuotaBytes, uploadStoredAttachment } from '#commands/files.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_BAD_REQUEST, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { hasSingleItem } from '#contracts/item-count.ts'

import { decodeCoreActorHeader, resolveCoreServiceCtx } from './authorization.ts'
import type { CoreActor } from './authorization.ts'
import { CORE_ACTOR_HEADER, coreFailure, CorePublicError } from './contract.ts'
import { publicDomainFailure } from './domain-errors.ts'
import type { CoreEnvironment } from './environment.ts'

export const readFileActor = (request: Request): CoreActor =>
  Result.getOrThrow(decodeCoreActorHeader(request.headers.get(CORE_ACTOR_HEADER)))

/**
 * Resolve the single workspace selector required by Core file transfers.
 *
 * @param {URL} url The internal file request URL.
 * @returns {string} The requested workspace identifier.
 */
export const fileWorkspaceId = function fileWorkspaceId(url: URL): string {
  const ids = url.searchParams.getAll('workspaceId')
  if (!hasSingleItem(ids) || !ids[0]) {
    throw coreFailure(HTTP_BAD_REQUEST, 'Workspace not specified')
  }
  return ids[0]
}

/**
 * Read the multipart file and retain its form for attachment-specific fields.
 *
 * @param {Request} request The authorized upload request.
 * @returns {Effect.Effect<{ file: File; form: FormData }, CorePublicError>} The validated file and its multipart form.
 */
export const readFileForm = function readFileForm(
  request: Request,
): Effect.Effect<{ file: File; form: FormData }, CorePublicError> {
  return Effect.gen(function* () {
    const form = yield* Effect.tryPromise({
      try: async () => request.formData(),
      catch: () => coreFailure(HTTP_BAD_REQUEST, 'Expected multipart/form-data'),
    })
    const file = form.get('file')
    if (!(file instanceof File)) {
      return yield* Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'Missing file field'))
    }
    return { file, form }
  })
}

export const logoResponse = async function logoResponse(
  request: Request,
  object: R2ObjectBody,
  cacheControl: string,
): Promise<Response> {
  if (request.method === 'HEAD') {
    await object.body.cancel()
  }
  return new Response(request.method === 'HEAD' ? undefined : object.body, {
    headers: {
      'content-type': object.httpMetadata?.contentType ?? 'application/octet-stream',
      'cache-control': cacheControl,
      'x-content-type-options': 'nosniff',
    },
  })
}

const uploadAttachmentResponse = Effect.fn('uploadAttachmentResponse')(function* (
  ctx: ServiceCtx,
  request: Request,
  env: CoreEnvironment,
): Effect.fn.Return<Response, unknown> {
  const { file, form } = yield* readFileForm(request)
  const entityType = form.get('entity_type') ?? form.get('entityType')
  const entityId = form.get('entity_id') ?? form.get('entityId')
  if (entityType !== 'issue' && entityType !== 'wiki_page') {
    return yield* Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'entityType must be issue or wiki_page'))
  }
  if (!Predicate.isString(entityId) || !entityId) {
    return yield* Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'entityId is required'))
  }
  const uploaded = yield* uploadStoredAttachment(ctx, { entityId, entityType, file }, storageQuotaBytes(env)).pipe(
    Effect.provide(BrowserCrypto.layerSecureRandom),
  )
  return Response.json(uploaded, {
    status: 201,
  })
})

const downloadAttachmentResponse = async function downloadAttachmentResponse(
  request: Request,
  env: CoreEnvironment,
  metadata: Awaited<ReturnType<typeof getAttachmentForDownload>>,
): Promise<Response> {
  const headers = {
    'content-type': metadata.contentType,
    'x-projektor-filename': encodeURIComponent(metadata.filename),
    'cache-control': 'private, no-store',
  }
  if (request.method === 'HEAD') {
    const object = await env.R2.head(metadata.r2Key)
    return object ? new Response(undefined, { headers }) : new Response(undefined, { status: 404 })
  }
  const object = await env.R2.get(metadata.r2Key)
  if (!object) {
    throw coreFailure(HTTP_NOT_FOUND, 'Object missing from storage')
  }
  // The native binding transports the R2 stream with cancellation and backpressure intact.
  return new Response(object.body, { headers })
}

const fileTransferErrorResponse = function fileTransferErrorResponse(error: unknown): Response {
  const selected = publicDomainFailure(error)
  const problem =
    selected instanceof CorePublicError
      ? selected
      : coreFailure(HTTP_INTERNAL_SERVER_ERROR, 'An unexpected error occurred.')
  if (!(selected instanceof CorePublicError)) {
    hostDiagnostics.error('[core]', { operation: 'fileTransfer', occurrenceId: problem.occurrenceId, cause: error })
  }
  return Response.json(
    { error: problem.message, occurrenceId: problem.occurrenceId },
    {
      headers: { 'cache-control': 'private, no-store' },
      status: problem.status,
    },
  )
}

/**
 * Only file bytes use native fetch. No external request is forwarded to a Hono router.
 *
 * @param {Request} request The internal attachment request with its actor header and workspace selector.
 * @param {CoreEnvironment} env The private Core bindings for attachment metadata and storage.
 * @returns {Effect.Effect<Response>} The upload result, streamed download, metadata, or public error response.
 */
export const handleCoreFileRequest = function handleCoreFileRequest(
  request: Request,
  env: CoreEnvironment,
): Effect.Effect<Response> {
  return Effect.gen(function* () {
    const url = new URL(request.url)
    const download = /^\/files\/(?<id>[^/]+)$/u.exec(url.pathname)?.groups
    const upload = url.pathname === '/files' && request.method === 'POST'
    if (!download && !upload) {
      return new Response('Not found', { status: 404 })
    }
    if (download && request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(undefined, { headers: { allow: 'GET, HEAD' }, status: 405 })
    }
    const actor = Result.try(() => readFileActor(request))
    if (Result.isFailure(actor)) {
      return yield* Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'Invalid file request'))
    }
    const workspaceId = fileWorkspaceId(url)
    const ctx = yield* resolveCoreServiceCtx(
      actor.success,
      { workspaceId, requiredCapability: upload ? 'write' : 'read' },
      env,
    )
    if (!download) {
      return yield* uploadAttachmentResponse(ctx, request, env)
    }
    const attachmentId = Result.try(() => decodeURIComponent(download.id))
    if (Result.isFailure(attachmentId)) {
      return yield* Effect.fail(coreFailure(HTTP_BAD_REQUEST, 'Invalid attachment identifier'))
    }
    const metadata = yield* Effect.tryPromise({
      try: async () => getAttachmentForDownload(ctx, attachmentId.success),
      catch: identity,
    })
    return yield* Effect.tryPromise({
      try: async () => downloadAttachmentResponse(request, env, metadata),
      catch: identity,
    })
  }).pipe(Effect.catchDefect(Effect.fail), Effect.match({ onSuccess: identity, onFailure: fileTransferErrorResponse }))
}
