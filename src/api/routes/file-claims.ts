import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { firstQueryValues, workspaceRoute, jsonResponse } from '#api/http/route.ts'
import { claimFiles, listFileClaims, releaseFiles } from '#api/services/file-claims.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

export const fileClaimsRoutes = [
  workspaceRoute('GET', '/api/file-claims', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { issueId, path, projectId, includeStale } = firstQueryValues(httpContext)

      return jsonResponse(yield* listFileClaims(ctx, { issueId, path, projectId, includeStale }))
    }),
  ),
  workspaceRoute('POST', '/api/file-claims', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* claimFiles(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('POST', '/api/file-claims/release', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* releaseFiles(ctx, payload))
      }),
  }),
]
