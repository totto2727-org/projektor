import { HttpServerRequest } from 'effect/http'
import { makeCoreClient } from 'projektor/core-client'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { authenticatedRoute, workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { composePlaybook } from '#api/services/playbook-compose.ts'
import { getPlaybook, listPlaybooks } from '#api/services/playbooks.ts'
import { serviceContext } from '#api/services/types.ts'
import { ComposePlaybookParams } from '#contracts/inputs/playbooks.ts'

export const playbooksRoutes = [
  authenticatedRoute('GET', '/api/playbooks', async (httpContext) => {
    try {
      return jsonResponse(
        await listPlaybooks({ core: makeCoreClient(httpContext.env.CORE), actor: httpContext.identity.actor }),
      )
    } catch (error) {
      return serviceErrToResponse(error)
    }
  }),
  workspaceRoute('POST', '/api/playbooks/:name/compose', {
    payload: HttpServerRequest.schemaBodyJson(ComposePlaybookParams),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(
        await composePlaybook(ctx, {
          name: pathParam(httpContext, 'name'),
          params: payload,
        }),
      )
    },
  }),
  authenticatedRoute('GET', '/api/playbooks/:name', async (httpContext) => {
    try {
      return jsonResponse(
        await getPlaybook(
          { core: makeCoreClient(httpContext.env.CORE), actor: httpContext.identity.actor },
          pathParam(httpContext, 'name'),
        ),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
