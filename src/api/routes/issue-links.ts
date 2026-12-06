import { Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { createLink, deleteLink, listLinksForIssue } from '#api/services/issue-links.ts'
import { resolveIssueIdParam } from '#api/services/issues.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'
import { LinkTypeInputEnum } from '#contracts/inputs/issues.ts'

const IssueLinkBody = Schema.Struct({
  targetIssueId: Schema.String,
  type: Schema.Literals(LinkTypeInputEnum.options),
})

/*
 * GET /api/issues/:issueId/links — accepts a ref ("PROJ-42") as well as a UUID, so the
 * browser can ask for these alongside the issue itself rather than after it (PROJ-438).
 */

// POST /api/issues/:issueId/links

// DELETE /api/issues/:issueId/links/:linkId

export const issueLinksRoutes = [
  workspaceRoute('GET', '/api/issues/:issueId/links', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const issueId = await resolveIssueIdParam(ctx, pathParam(httpContext, 'issueId'))
      return jsonResponse(await listLinksForIssue(ctx, { issueId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/issues/:issueId/links', {
    payload: HttpServerRequest.schemaBodyJson(IssueLinkBody, { onExcessProperty: 'error' }),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)

      return jsonResponse(
        await createLink(ctx, { ...payload, sourceIssueId: pathParam(httpContext, 'issueId') }),
        HTTP_CREATED,
      )
    },
  }),
  workspaceRoute('DELETE', '/api/issues/:issueId/links/:linkId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteLink(ctx, { id: pathParam(httpContext, 'linkId') }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
