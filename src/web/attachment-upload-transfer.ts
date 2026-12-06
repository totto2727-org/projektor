import { Effect, Option, Schema } from 'effect'

import { HTTP_BAD_GATEWAY, HTTP_TOO_MANY_REQUESTS } from '#contracts/http-status.ts'
import { RateLimitResult, rateLimitTestPolicy } from '#contracts/request-rate-limit.ts'

import { UploadedAttachmentSchema } from './attachments.ts'
import type { UploadAttachmentInput, UploadedAttachment } from './attachments.ts'
import { transferCoreBinary } from './core-binary.ts'
import { coreResult } from './core.ts'
import { RequestServices } from './request.ts'
import { ApiError } from './server/errors.ts'

const decodeUploadedAttachment = Schema.decodeEffect(Schema.fromJsonString(UploadedAttachmentSchema))

const toUploadError = (error: unknown): ApiError =>
  error instanceof ApiError
    ? error
    : new ApiError({ kind: 'request', status: HTTP_BAD_GATEWAY, message: 'The operation could not be completed.' })

export const uploadToCore = function uploadToCore(
  input: UploadAttachmentInput,
  workspaceId: string,
): Effect.Effect<UploadedAttachment, ApiError, RequestServices> {
  const form = new FormData()
  form.set('file', input.file)
  form.set('entityType', input.entityType)
  form.set('entityId', input.entityId)
  return Effect.gen(function* () {
    const services = yield* RequestServices
    const limited = yield* coreResult(
      RateLimitResult,
      services.core.apiCheckRateLimit({
        ip: services.request.headers.get('cf-connecting-ip') ?? undefined,
        testPolicy: rateLimitTestPolicy(services.env),
      }),
    )
    if (Option.isSome(limited)) {
      return yield* new ApiError({
        kind: 'request',
        status: HTTP_TOO_MANY_REQUESTS,
        message: 'Too many requests',
        details: {
          retryAfter: limited.value.retryAfter,
        },
      })
    }
    return yield* transferCoreBinary(`/files?workspaceId=${encodeURIComponent(workspaceId)}`, {
      body: form,
      method: 'POST',
    })
  }).pipe(
    Effect.flatMap((response) => Effect.tryPromise(async () => response.text())),
    Effect.flatMap(decodeUploadedAttachment),
    Effect.mapError(toUploadError),
  )
}
