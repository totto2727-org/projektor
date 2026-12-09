import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { workspaceRoute, pathParam, jsonResponse, optionalJsonObject } from '#api/http/route.ts'
import { serviceContext } from '#api/services/types.ts'
import * as wikiDraftsService from '#api/services/wiki-drafts.ts'
import * as wikiWatchersService from '#api/services/wiki-watchers.ts'
import * as wikiService from '#api/services/wiki.ts'
import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'

export const wikiPagesRoutes = [
  workspaceRoute('GET', '/api/wiki/:slug/backlinks', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* wikiService.getWikiBacklinks(ctx, pathParam(httpContext, 'slug')))
    }),
  ),
  workspaceRoute('GET', '/api/wiki/:slug/revisions/:revisionId', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(
        yield* wikiService.getWikiRevision(ctx, pathParam(httpContext, 'slug'), pathParam(httpContext, 'revisionId')),
      )
    }),
  ),
  workspaceRoute('GET', '/api/wiki/:slug/revisions/:revisionId/diff', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(
        yield* wikiService.getWikiRevisionDiff(
          ctx,
          pathParam(httpContext, 'slug'),
          pathParam(httpContext, 'revisionId'),
          {
            against: httpContext.url.searchParams.get('against') ?? undefined,
          },
        ),
      )
    }),
  ),
  workspaceRoute('GET', '/api/wiki/:slug/revisions', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* wikiService.listWikiRevisions(ctx, pathParam(httpContext, 'slug')))
    }),
  ),
  workspaceRoute('GET', '/api/wiki/:slug', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      const page = yield* wikiService.getWikiPage(ctx, pathParam(httpContext, 'slug'))
      // PROJ-809: the ETag is the revision pointer for the returned content.
      return jsonResponse(page, HTTP_OK, { ETag: `"${page.revisionId ?? 'none'}"` })
    }),
  ),
  workspaceRoute('POST', '/api/wiki', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)

        return jsonResponse(yield* wikiService.createWikiPage(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('PUT', '/api/wiki/:slug', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)

        return jsonResponse(yield* wikiService.updateWikiPage(ctx, pathParam(httpContext, 'slug'), payload))
      }),
  }),
  workspaceRoute('POST', '/api/wiki/:slug/verify', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* wikiService.verifyWikiPage(ctx, pathParam(httpContext, 'slug')))
    }),
  ),
  workspaceRoute('POST', '/api/wiki/:slug/watch', {
    payload: optionalJsonObject,
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)

        return jsonResponse(yield* wikiWatchersService.watchWikiPage(ctx, pathParam(httpContext, 'slug'), payload))
      }),
  }),
  workspaceRoute('DELETE', '/api/wiki/:slug/watch', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* wikiWatchersService.unwatchWikiPage(ctx, pathParam(httpContext, 'slug')))
    }),
  ),
  workspaceRoute('GET', '/api/wiki/:slug/draft', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* wikiDraftsService.getWikiDraft(ctx, pathParam(httpContext, 'slug')))
    }),
  ),
  workspaceRoute('PUT', '/api/wiki/:slug/draft', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)

        return jsonResponse(yield* wikiDraftsService.saveWikiDraft(ctx, pathParam(httpContext, 'slug'), payload))
      }),
  }),
  workspaceRoute('DELETE', '/api/wiki/:slug/draft', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* wikiDraftsService.discardWikiDraft(ctx, pathParam(httpContext, 'slug')))
    }),
  ),
  workspaceRoute('PATCH', '/api/wiki/:slug', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)

        return jsonResponse(yield* wikiService.patchWikiPage(ctx, pathParam(httpContext, 'slug'), payload))
      }),
  }),
  workspaceRoute('DELETE', '/api/wiki/:slug', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      const cascade = (httpContext.url.searchParams.get('cascade') ?? undefined) === 'true'
      return jsonResponse(yield* wikiService.deleteWikiPage(ctx, pathParam(httpContext, 'slug'), { cascade }))
    }),
  ),
]
