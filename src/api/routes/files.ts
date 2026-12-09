import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { coreFileRequest } from '#api/http/core-files.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import * as filesService from '#api/services/files.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

const attachmentFilename = function attachmentFilename(headers: Headers): string {
  try {
    return decodeURIComponent(headers.get('x-projektor-filename') ?? 'attachment')
  } catch {
    return 'attachment'
  }
}

export const filesRoutes = [
  workspaceRoute({ method: 'GET', allowQueryWorkspaceFallback: true }, '/api/files', (httpContext) =>
    Effect.gen(function* () {
      return jsonResponse(
        yield* filesService.listAttachments(serviceContext(httpContext), {
          entityType: httpContext.url.searchParams.get('entityType') ?? undefined,
          entityId: httpContext.url.searchParams.get('entityId') ?? undefined,
        }),
      )
    }),
  ),
  workspaceRoute('POST', '/api/files/links', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.map(filesService.createLinkAttachment(serviceContext(httpContext), payload), (result) =>
        jsonResponse(result, HTTP_CREATED),
      ),
  }),
  workspaceRoute('POST', '/api/files', (httpContext) =>
    Effect.gen(function* () {
      const response = yield* coreFileRequest(httpContext, '/files', httpContext.request)
      return new Response(
        response.body,
        fieldsInOrder([
          ['status', response.ok ? HTTP_CREATED : response.status],
          ['headers', response.headers],
        ]),
      )
    }),
  ),
  workspaceRoute('PATCH', '/api/files/:id/review-status', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.map(
        filesService.setAttachmentReviewStatus(serviceContext(httpContext), {
          ...payload,
          attachmentId: pathParam(httpContext, 'id'),
        }),
        jsonResponse,
      ),
  }),
  workspaceRoute({ method: 'GET', allowQueryWorkspaceFallback: true }, '/api/files/:id/metadata', (httpContext) =>
    Effect.gen(function* () {
      return jsonResponse(
        yield* filesService.getAttachment(serviceContext(httpContext), { id: pathParam(httpContext, 'id') }),
      )
    }),
  ),
  workspaceRoute({ method: 'GET', allowQueryWorkspaceFallback: true }, '/api/files/:id', (httpContext) =>
    Effect.gen(function* () {
      const response = yield* coreFileRequest(httpContext, `/files/${encodeURIComponent(pathParam(httpContext, 'id'))}`)
      if (!response.ok) {
        return response
      }
      const contentType = response.headers.get('content-type') ?? 'application/octet-stream'
      const filename = attachmentFilename(response.headers)
      const inline = INLINE_TYPES.has(contentType)
      return new Response(response.body, {
        headers: {
          'Content-Type': inline ? contentType : 'application/octet-stream',
          'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename.replaceAll(/[\r\n"\\]/gu, '_')}"`,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'",
        },
      })
    }),
  ),
  workspaceRoute('DELETE', '/api/files/:id', (httpContext) =>
    Effect.gen(function* () {
      yield* filesService.deleteAttachment(serviceContext(httpContext), { id: pathParam(httpContext, 'id') })
      return new Response(undefined, { status: 204 })
    }),
  ),
]
