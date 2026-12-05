import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { serviceContext } from '#api/services/types.ts'
import * as wikiDraftsService from '#api/services/wiki-drafts.ts'
import * as wikiWatchersService from '#api/services/wiki-watchers.ts'
import * as wikiService from '#api/services/wiki.ts'
import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'

export const wikiPagesRoutes = [
  workspaceRoute('GET', '/api/wiki/:slug/backlinks', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiService.getWikiBacklinks(ctx, pathParam(httpContext, 'slug')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/:slug/revisions/:revisionId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await wikiService.getWikiRevision(ctx, pathParam(httpContext, 'slug'), pathParam(httpContext, 'revisionId')),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/:slug/revisions/:revisionId/diff', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await wikiService.getWikiRevisionDiff(
          ctx,
          pathParam(httpContext, 'slug'),
          pathParam(httpContext, 'revisionId'),
          {
            against: httpContext.url.searchParams.get('against') ?? undefined,
          },
        ),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/:slug/revisions', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiService.listWikiRevisions(ctx, pathParam(httpContext, 'slug')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/:slug', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const page = await wikiService.getWikiPage(ctx, pathParam(httpContext, 'slug'))
      // PROJ-809: the ETag is the revision pointer for the returned content.
      return jsonResponse(page, HTTP_OK, { ETag: `"${page.revisionId ?? 'none'}"` })
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/wiki', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request)
      return jsonResponse(await wikiService.createWikiPage(ctx, body), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PUT', '/api/wiki/:slug', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request)
      return jsonResponse(await wikiService.updateWikiPage(ctx, pathParam(httpContext, 'slug'), body))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/wiki/:slug/verify', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiService.verifyWikiPage(ctx, pathParam(httpContext, 'slug')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/wiki/:slug/watch', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request).catch(() => ({}))
      return jsonResponse(await wikiWatchersService.watchWikiPage(ctx, pathParam(httpContext, 'slug'), body))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/wiki/:slug/watch', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiWatchersService.unwatchWikiPage(ctx, pathParam(httpContext, 'slug')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/:slug/draft', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiDraftsService.getWikiDraft(ctx, pathParam(httpContext, 'slug')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PUT', '/api/wiki/:slug/draft', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request)
      return jsonResponse(await wikiDraftsService.saveWikiDraft(ctx, pathParam(httpContext, 'slug'), body))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/wiki/:slug/draft', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiDraftsService.discardWikiDraft(ctx, pathParam(httpContext, 'slug')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/wiki/:slug', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request)
      return jsonResponse(await wikiService.patchWikiPage(ctx, pathParam(httpContext, 'slug'), body))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/wiki/:slug', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const cascade = (httpContext.url.searchParams.get('cascade') ?? undefined) === 'true'
      return jsonResponse(await wikiService.deleteWikiPage(ctx, pathParam(httpContext, 'slug'), { cascade }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
