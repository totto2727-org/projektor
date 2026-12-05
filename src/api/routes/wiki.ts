import { Iterable, Predicate } from 'effect'

import { jsonBody } from '#api/http/body.ts'
import { coreFileRequest } from '#api/http/core-files.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { serviceContext } from '#api/services/types.ts'
import * as wikiWatchersService from '#api/services/wiki-watchers.ts'
import * as wikiService from '#api/services/wiki.ts'

// PROJ-489 (R7): must be registered before the /:slug catch-all below, same as
// /tree, /search, /broken-links above.

// PROJ-491 (R9): must be registered before the /:slug catch-all below, same as
// /tree, /search, /broken-links, /stale-pages above.

/*
 * PROJ-493 (R11): must be registered before the /:slug catch-all below, same as every
 * other fixed-path route above.
 */

/*
 * PROJ-496 (R14): must be registered before the /:slug catch-all below, same as every
 * other fixed-path route above.
 */

/*
 * PROJ-497 (R15): must be registered before the /:slug catch-all below, same as every
 * other fixed-path route above. REST-only — see AGENTS.md's "Deliberate REST↔MCP
 * parity exceptions" for why (binary zip response, same rationale as file downloads).
 */

export const wikiRoutes = [
  workspaceRoute('GET', '/api/wiki', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
      const parentId = httpContext.url.searchParams.get('parentId') ?? undefined
      const type = httpContext.url.searchParams.get('type') ?? undefined
      const status = httpContext.url.searchParams.get('status') ?? undefined
      const tags = httpContext.url.searchParams.get('tags') ?? undefined
      /*
       * PROJ-525: "true"/"1" opt-in for the template-picker's own use case; any other
       * value (including absent) leaves the schema's default false in place.
       */
      const includeTemplatesParam = httpContext.url.searchParams.get('includeTemplates') ?? undefined
      const includeTemplates = includeTemplatesParam === 'true' || includeTemplatesParam === '1' ? true : undefined
      return jsonResponse(
        await wikiService.listWikiPages(ctx, {
          parentId,
          projectId,
          type,
          status,
          tags,
          includeTemplates,
          includeWorkspacePages: httpContext.url.searchParams.get('includeWorkspacePages') ?? undefined,
        }),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/tree', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
      return jsonResponse(
        await wikiService.getWikiTree(ctx, {
          projectId,
          includeWorkspacePages: httpContext.url.searchParams.get('includeWorkspacePages') ?? undefined,
        }),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/search', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const searchTerm = httpContext.url.searchParams.get('q') ?? ''
    const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
    const limit = httpContext.url.searchParams.get('limit') ?? undefined
    const offset = httpContext.url.searchParams.get('offset') ?? undefined
    const updatedSince = httpContext.url.searchParams.get('updatedSince') ?? undefined
    const type = httpContext.url.searchParams.get('type') ?? undefined
    const status = httpContext.url.searchParams.get('status') ?? undefined
    const tags = httpContext.url.searchParams.get('tags') ?? undefined
    try {
      return jsonResponse(
        await wikiService.searchWiki(ctx, {
          query: searchTerm,
          projectId,
          limit,
          offset,
          updatedSince,
          type,
          status,
          tags,
          includeWorkspacePages: httpContext.url.searchParams.get('includeWorkspacePages') ?? undefined,
        }),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/broken-links', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
      return jsonResponse(await wikiService.listBrokenWikiLinks(ctx, { projectId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/stale-pages', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
      const limit = httpContext.url.searchParams.get('limit') ?? undefined
      const offset = httpContext.url.searchParams.get('offset') ?? undefined
      return jsonResponse(
        await wikiService.listStaleWikiPages(ctx, {
          projectId,
          limit,
          offset,
          includeWorkspacePages: httpContext.url.searchParams.get('includeWorkspacePages') ?? undefined,
        }),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/templates', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
      return jsonResponse(await wikiService.listWikiTemplates(ctx, { projectId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/wiki/backfill-links', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request).catch(() => ({}))
      return jsonResponse(await wikiService.backfillWikiLinks(ctx, body))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/watches', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiWatchersService.listWikiWatches(ctx))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/notifications', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const unreadOnly = httpContext.url.searchParams.get('unreadOnly') ?? undefined
      const limit = httpContext.url.searchParams.get('limit') ?? undefined
      const offset = httpContext.url.searchParams.get('offset') ?? undefined
      return jsonResponse(await wikiWatchersService.listWikiNotifications(ctx, { unreadOnly, limit, offset }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/wiki/notifications/read', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const body = await jsonBody(httpContext.request).catch(() => ({}))
      return jsonResponse(await wikiWatchersService.markWikiNotificationsRead(ctx, body))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/trash', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
      const limit = httpContext.url.searchParams.get('limit') ?? undefined
      const offset = httpContext.url.searchParams.get('offset') ?? undefined
      return jsonResponse(await wikiService.listWikiTrash(ctx, { projectId, limit, offset }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/wiki/trash/:id/undelete', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiService.undeleteWikiPage(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/wiki/purge-trash', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await wikiService.purgeExpiredWikiPages(ctx))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/changes', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const since = httpContext.url.searchParams.get('since') ?? undefined
      const limit = httpContext.url.searchParams.get('limit') ?? undefined
      const projectId = httpContext.url.searchParams.get('projectId') ?? undefined
      const watchedOnly = httpContext.url.searchParams.get('watchedOnly') ?? undefined
      return jsonResponse(await wikiWatchersService.listWikiChanges(ctx, { since, limit, projectId, watchedOnly }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/wiki/export', async (httpContext) => {
    const query = new URLSearchParams()
    Iterable.forEach(['scope', 'projectId', 'pageId'], (name) => {
      const value = httpContext.url.searchParams.get(name) ?? undefined
      if (Predicate.isNotNullish(value)) {
        query.set(name, value)
      }
    })
    return coreFileRequest(httpContext, `/wiki-export?${query}`)
  }),
]
