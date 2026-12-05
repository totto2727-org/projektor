'use server'

import { Effect, Schema } from 'effect'

import { HTTP_FORBIDDEN, HTTP_PAYLOAD_TOO_LARGE } from '#contracts/http-status.ts'

import { uploadToCore } from './attachment-upload-transfer.ts'
import { MAX_SERVER_FUNCTION_UPLOAD_BYTES, UploadAttachmentInputSchema } from './attachments.ts'
import type { UploadAttachmentInput, UploadedAttachment } from './attachments.ts'
import { EFFRONT } from './effront.ts'
import type { ActionResult } from './function-result.ts'
import { actionFailure } from './function-result.ts'
import { RequestServices } from './request.ts'
import { ApiError } from './server/errors.ts'
import { resolveFunctionContext } from './server/function-context.ts'
import { checkSameOriginMutation } from './server/mutation.ts'

/** Native form action. Effront owns decoding, request limits and page refresh. */
export const uploadAttachment = EFFRONT.ServerFn.make({
  handler: (_previous: unknown, input: UploadAttachmentInput) =>
    Effect.gen(function* () {
      const services = yield* RequestServices
      return yield* Effect.scoped(
        Effect.gen(function* () {
          yield* checkSameOriginMutation(services.request)
          const context = yield* resolveFunctionContext(input, { requireWorkspace: true })
          // Preserve the Web transport's effective 10 MiB limit, not the API's larger cap.
          if (input.file.size > MAX_SERVER_FUNCTION_UPLOAD_BYTES) {
            return yield* new ApiError({
              kind: 'request',
              status: HTTP_PAYLOAD_TOO_LARGE,
              message: 'File too large (max 10 MB)',
            })
          }
          const { selection } = context.scope
          if (selection.kind !== 'workspace' && selection.kind !== 'project') {
            return yield* new ApiError({
              kind: 'request',
              status: HTTP_FORBIDDEN,
              message: 'Selected workspace is not accessible.',
            })
          }
          return yield* uploadToCore(input, selection.workspace.id)
        }),
      ).pipe(
        Effect.map((value): ActionResult<UploadedAttachment> => ({ ok: true, value })),
        Effect.catchTags({
          ApiError: (error) =>
            Effect.succeed<ActionResult<UploadedAttachment>>(actionFailure(error.status, error.message)),
          ScopeError: (error) =>
            Effect.succeed<ActionResult<UploadedAttachment>>(actionFailure(error.status, error.message)),
        }),
        Effect.ensuring(services.invalidate),
      )
    }),
  input: [Schema.Unknown, Schema.fromFormData(UploadAttachmentInputSchema)] as const,
})

/** Inline editor insertion needs the returned ID without discarding its draft/cursor. */
export const uploadInlineImage = EFFRONT.ServerFn.make({
  handler: (input: UploadAttachmentInput) =>
    Effect.gen(function* () {
      const services = yield* RequestServices
      return yield* Effect.scoped(
        Effect.gen(function* () {
          yield* checkSameOriginMutation(services.request)
          const context = yield* resolveFunctionContext(input, { requireWorkspace: true })
          // Preserve the Web transport's effective 10 MiB limit, not the API's larger cap.
          if (input.file.size > MAX_SERVER_FUNCTION_UPLOAD_BYTES) {
            return yield* new ApiError({
              kind: 'request',
              status: HTTP_PAYLOAD_TOO_LARGE,
              message: 'File too large (max 10 MB)',
            })
          }
          const { selection } = context.scope
          if (selection.kind !== 'workspace' && selection.kind !== 'project') {
            return yield* new ApiError({
              kind: 'request',
              status: HTTP_FORBIDDEN,
              message: 'Selected workspace is not accessible.',
            })
          }
          return yield* uploadToCore(input, selection.workspace.id)
        }),
      ).pipe(
        Effect.map((value): ActionResult<UploadedAttachment> => ({ ok: true, value })),
        Effect.catchTags({
          ApiError: (error) =>
            Effect.succeed<ActionResult<UploadedAttachment>>(actionFailure(error.status, error.message)),
          ScopeError: (error) =>
            Effect.succeed<ActionResult<UploadedAttachment>>(actionFailure(error.status, error.message)),
        }),
        Effect.ensuring(services.invalidate),
      )
    }),
  input: UploadAttachmentInputSchema,
})
