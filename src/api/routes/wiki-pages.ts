import { Hono } from 'hono'

import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { ctxFromHono } from '#api/services/types.ts'
import * as wikiDraftsService from '#api/services/wiki-drafts.ts'
import * as wikiWatchersService from '#api/services/wiki-watchers.ts'
import * as wikiService from '#api/services/wiki.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'
import type { HonoEnv } from '#types'

export const wikiPagesRouter = new Hono<HonoEnv>()

wikiPagesRouter.get('/:slug/backlinks', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiService.getWikiBacklinks(ctx, httpContext.req.param('slug')))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.get('/:slug/revisions/:revisionId', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(
      await wikiService.getWikiRevision(ctx, httpContext.req.param('slug'), httpContext.req.param('revisionId')),
    )
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.get('/:slug/revisions/:revisionId/diff', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(
      await wikiService.getWikiRevisionDiff(ctx, httpContext.req.param('slug'), httpContext.req.param('revisionId'), {
        against: httpContext.req.query('against'),
      }),
    )
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.get('/:slug/revisions', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiService.listWikiRevisions(ctx, httpContext.req.param('slug')))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.get('/:slug', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const page = await wikiService.getWikiPage(ctx, httpContext.req.param('slug'))
    // PROJ-809: the ETag is the revision pointer for the returned content.
    httpContext.header('ETag', `"${page.revisionId ?? 'none'}"`)
    return httpContext.json(page)
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.post('/', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const body = await jsonBody(httpContext)
    return httpContext.json(await wikiService.createWikiPage(ctx, body), HTTP_CREATED)
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.put('/:slug', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const body = await jsonBody(httpContext)
    return httpContext.json(await wikiService.updateWikiPage(ctx, httpContext.req.param('slug'), body))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.post('/:slug/verify', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiService.verifyWikiPage(ctx, httpContext.req.param('slug')))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.post('/:slug/watch', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const body = await jsonBody(httpContext).catch(() => ({}))
    return httpContext.json(await wikiWatchersService.watchWikiPage(ctx, httpContext.req.param('slug'), body))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.delete('/:slug/watch', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiWatchersService.unwatchWikiPage(ctx, httpContext.req.param('slug')))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.get('/:slug/draft', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiDraftsService.getWikiDraft(ctx, httpContext.req.param('slug')))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.put('/:slug/draft', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const body = await jsonBody(httpContext)
    return httpContext.json(await wikiDraftsService.saveWikiDraft(ctx, httpContext.req.param('slug'), body))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.delete('/:slug/draft', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiDraftsService.discardWikiDraft(ctx, httpContext.req.param('slug')))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.patch('/:slug', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const body = await jsonBody(httpContext)
    return httpContext.json(await wikiService.patchWikiPage(ctx, httpContext.req.param('slug'), body))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiPagesRouter.delete('/:slug', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const cascade = httpContext.req.query('cascade') === 'true'
    return httpContext.json(await wikiService.deleteWikiPage(ctx, httpContext.req.param('slug'), { cascade }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})
