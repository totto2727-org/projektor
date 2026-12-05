import { Iterable, Predicate } from 'effect'
import { Hono } from 'hono'

import { jsonBody } from '#api/http/body.ts'
import { coreFileRequest } from '#api/http/core-files.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { ctxFromHono } from '#api/services/types.ts'
import * as wikiWatchersService from '#api/services/wiki-watchers.ts'
import * as wikiService from '#api/services/wiki.ts'
import type { HonoEnv } from '#types'

import { wikiPagesRouter } from './wiki-pages.ts'

export const wikiRouter = new Hono<HonoEnv>()

wikiRouter.get('/', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const projectId = httpContext.req.query('projectId')
    const parentId = httpContext.req.query('parentId')
    const type = httpContext.req.query('type')
    const status = httpContext.req.query('status')
    const tags = httpContext.req.query('tags')
    /*
     * PROJ-525: "true"/"1" opt-in for the template-picker's own use case; any other
     * value (including absent) leaves the schema's default false in place.
     */
    const includeTemplatesParam = httpContext.req.query('includeTemplates')
    const includeTemplates = includeTemplatesParam === 'true' || includeTemplatesParam === '1' ? true : undefined
    return httpContext.json(
      await wikiService.listWikiPages(ctx, {
        parentId,
        projectId,
        type,
        status,
        tags,
        includeTemplates,
        includeWorkspacePages: httpContext.req.query('includeWorkspacePages'),
      }),
    )
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.get('/tree', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const projectId = httpContext.req.query('projectId')
    return httpContext.json(
      await wikiService.getWikiTree(ctx, {
        projectId,
        includeWorkspacePages: httpContext.req.query('includeWorkspacePages'),
      }),
    )
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.get('/search', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  const searchTerm = httpContext.req.query('q') ?? ''
  const projectId = httpContext.req.query('projectId')
  const limit = httpContext.req.query('limit')
  const offset = httpContext.req.query('offset')
  const updatedSince = httpContext.req.query('updatedSince')
  const type = httpContext.req.query('type')
  const status = httpContext.req.query('status')
  const tags = httpContext.req.query('tags')
  try {
    return httpContext.json(
      await wikiService.searchWiki(ctx, {
        query: searchTerm,
        projectId,
        limit,
        offset,
        updatedSince,
        type,
        status,
        tags,
        includeWorkspacePages: httpContext.req.query('includeWorkspacePages'),
      }),
    )
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.get('/broken-links', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const projectId = httpContext.req.query('projectId')
    return httpContext.json(await wikiService.listBrokenWikiLinks(ctx, { projectId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

// PROJ-489 (R7): must be registered before the /:slug catch-all below, same as
// /tree, /search, /broken-links above.
wikiRouter.get('/stale-pages', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const projectId = httpContext.req.query('projectId')
    const limit = httpContext.req.query('limit')
    const offset = httpContext.req.query('offset')
    return httpContext.json(
      await wikiService.listStaleWikiPages(ctx, {
        projectId,
        limit,
        offset,
        includeWorkspacePages: httpContext.req.query('includeWorkspacePages'),
      }),
    )
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

// PROJ-491 (R9): must be registered before the /:slug catch-all below, same as
// /tree, /search, /broken-links, /stale-pages above.
wikiRouter.get('/templates', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const projectId = httpContext.req.query('projectId')
    return httpContext.json(await wikiService.listWikiTemplates(ctx, { projectId }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.post('/backfill-links', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const body = await jsonBody(httpContext).catch(() => ({}))
    return httpContext.json(await wikiService.backfillWikiLinks(ctx, body))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

/*
 * PROJ-493 (R11): must be registered before the /:slug catch-all below, same as every
 * other fixed-path route above.
 */
wikiRouter.get('/watches', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiWatchersService.listWikiWatches(ctx))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.get('/notifications', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const unreadOnly = httpContext.req.query('unreadOnly')
    const limit = httpContext.req.query('limit')
    const offset = httpContext.req.query('offset')
    return httpContext.json(await wikiWatchersService.listWikiNotifications(ctx, { unreadOnly, limit, offset }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.post('/notifications/read', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const body = await jsonBody(httpContext).catch(() => ({}))
    return httpContext.json(await wikiWatchersService.markWikiNotificationsRead(ctx, body))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

/*
 * PROJ-496 (R14): must be registered before the /:slug catch-all below, same as every
 * other fixed-path route above.
 */
wikiRouter.get('/trash', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const projectId = httpContext.req.query('projectId')
    const limit = httpContext.req.query('limit')
    const offset = httpContext.req.query('offset')
    return httpContext.json(await wikiService.listWikiTrash(ctx, { projectId, limit, offset }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.post('/trash/:id/undelete', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiService.undeleteWikiPage(ctx, httpContext.req.param('id')))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.post('/purge-trash', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    return httpContext.json(await wikiService.purgeExpiredWikiPages(ctx))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

wikiRouter.get('/changes', async (httpContext) => {
  const ctx = ctxFromHono(httpContext)
  try {
    const since = httpContext.req.query('since')
    const limit = httpContext.req.query('limit')
    const projectId = httpContext.req.query('projectId')
    const watchedOnly = httpContext.req.query('watchedOnly')
    return httpContext.json(await wikiWatchersService.listWikiChanges(ctx, { since, limit, projectId, watchedOnly }))
  } catch (caughtError) {
    return serviceErrToResponse(httpContext, caughtError)
  }
})

/*
 * PROJ-497 (R15): must be registered before the /:slug catch-all below, same as every
 * other fixed-path route above. REST-only — see AGENTS.md's "Deliberate REST↔MCP
 * parity exceptions" for why (binary zip response, same rationale as file downloads).
 */
wikiRouter.get('/export', async (httpContext) => {
  const query = new URLSearchParams()
  Iterable.forEach(['scope', 'projectId', 'pageId'], (name) => {
    const value = httpContext.req.query(name)
    if (Predicate.isNotNullish(value)) {
      query.set(name, value)
    }
  })
  return coreFileRequest(httpContext, `/wiki-export?${query}`)
})

wikiRouter.route('/', wikiPagesRouter)
