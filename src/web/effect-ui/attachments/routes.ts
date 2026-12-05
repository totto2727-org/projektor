import { ByteSize, Effect, Schema } from 'effect'
import { HttpIncomingMessage, HttpRouter, HttpServerError, HttpServerResponse } from 'effect/http'
import type { HttpServerRequest } from 'effect/http'

import {
  HTTP_BAD_REQUEST,
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_UNSUPPORTED_MEDIA_TYPE,
} from '#contracts/http-status.ts'
import { uploadToCore } from '@/attachment-upload-transfer.ts'
import {
  MAX_SERVER_FUNCTION_UPLOAD_BYTES,
  UploadAttachmentInputSchema,
  UploadedAttachmentSchema,
} from '@/attachments.ts'
import type { UploadAttachmentInput, UploadedAttachment } from '@/attachments.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveWorkspaceFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

export const ATTACHMENT_UPLOAD_PATH = '/attachments/upload'

const cap = ByteSize.bytes(MAX_SERVER_FUNCTION_UPLOAD_BYTES)
const headers = { 'cache-control': 'private, no-store' }
const encodeSuccess = HttpServerResponse.schemaJson(
  Schema.Struct({ ok: Schema.Literal(true), value: UploadedAttachmentSchema }),
)
const encodeFailure = HttpServerResponse.schemaJson(
  Schema.Struct({ ok: Schema.Literal(false), status: Schema.Number, message: Schema.String }),
)
const decodeForm = Schema.decodeEffect(Schema.fromFormData(UploadAttachmentInputSchema))

const invalidForm = (): ScopeError => new ScopeError(HTTP_BAD_REQUEST, 'Select a file and a valid attachment target.')
const oversized = (): ApiError =>
  new ApiError({
    kind: 'request',
    status: HTTP_PAYLOAD_TOO_LARGE,
    message: 'Upload exceeds the 10 MiB limit including form data.',
  })

const readUpload = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<UploadAttachmentInput, ApiError | ScopeError> =>
  Effect.gen(function* () {
    const contentType = request.headers['content-type'] ?? ''
    const mediaType = contentType.split(';')[0]?.trim().toLowerCase()
    if (mediaType !== 'multipart/form-data') {
      return yield* new ApiError({
        kind: 'request',
        status: HTTP_UNSUPPORTED_MEDIA_TYPE,
        message: 'Send attachment uploads as multipart form data.',
      })
    }
    const body = yield* request.arrayBuffer.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, cap),
      Effect.mapError(({ reason }) =>
        reason instanceof HttpServerError.RequestParseError && reason.reason === 'BodyTooLarge'
          ? oversized()
          : invalidForm(),
      ),
    )
    // Effect's persisted multipart parser needs a filesystem. On Workers use native FormData only after bounded reading.
    const form = yield* Effect.tryPromise({
      try: async () => new Response(body, { headers: { 'content-type': contentType } }).formData(),
      catch: invalidForm,
    })
    const input = yield* decodeForm(form).pipe(Effect.mapError(invalidForm))
    if (input.file.size > MAX_SERVER_FUNCTION_UPLOAD_BYTES) {
      return yield* oversized()
    }
    return input
  })

const upload = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<UploadedAttachment, ApiError | ScopeError, RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    return yield* Effect.gen(function* () {
      yield* checkSameOriginMutation(services.request)
      const input = yield* readUpload(request)
      const context = yield* resolveWorkspaceFunctionContext({ workspaceSlug: input.workspaceSlug })
      const { selection } = context.scope
      if (selection.kind !== 'workspace' && selection.kind !== 'project') {
        return yield* new ScopeError(HTTP_FORBIDDEN, 'Selected workspace is not accessible.')
      }
      return yield* runBrowserCommand(context, () => uploadToCore(input, selection.workspace.id))
    }).pipe(Effect.ensuring(services.invalidate))
  })

const internalFailure = HttpServerResponse.jsonUnsafe(
  { ok: false, status: HTTP_INTERNAL_SERVER_ERROR, message: 'The upload could not be completed.' },
  { status: HTTP_INTERNAL_SERVER_ERROR, headers },
)

const respond = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> =>
  upload(request).pipe(
    Effect.matchEffect({
      onSuccess: (value) => encodeSuccess({ ok: true, value }, { status: HTTP_CREATED, headers }),
      onFailure: ({ status, message }) => encodeFailure({ ok: false, status, message }, { status, headers }),
    }),
    Effect.orElseSucceed(() => internalFailure),
  )

/**
 * Register the same-origin browser multipart upload endpoint.
 *
 * @returns {ReturnType<typeof HttpRouter.add>} The route layer with per-request Web services.
 */
export const attachmentRoutes = (): ReturnType<typeof HttpRouter.add<never, RequestServices>> =>
  HttpRouter.add('POST', ATTACHMENT_UPLOAD_PATH, respond)
