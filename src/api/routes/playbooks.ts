import { Effect } from 'effect'
import { HttpServerRequest } from 'effect/http'
import { makeCoreClient } from 'projektor/core-client'

import { authenticatedRoute, workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { composePlaybook } from '#api/services/playbook-compose.ts'
import { getPlaybook, listPlaybooks } from '#api/services/playbooks.ts'
import { serviceContext } from '#api/services/types.ts'
import { ComposePlaybookParams } from '#contracts/inputs/playbooks.ts'

export const playbooksRoutes = [
  authenticatedRoute('GET', '/api/playbooks', (httpContext) =>
    Effect.gen(function* () {
      return jsonResponse(
        yield* listPlaybooks({ core: makeCoreClient(httpContext.env.CORE), actor: httpContext.identity.actor }),
      )
    }),
  ),
  workspaceRoute('POST', '/api/playbooks/:name/compose', {
    payload: HttpServerRequest.schemaBodyJson(ComposePlaybookParams),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(
          yield* composePlaybook(ctx, {
            name: pathParam(httpContext, 'name'),
            params: payload,
          }),
        )
      }),
  }),
  authenticatedRoute('GET', '/api/playbooks/:name', (httpContext) =>
    Effect.gen(function* () {
      return jsonResponse(
        yield* getPlaybook(
          { core: makeCoreClient(httpContext.env.CORE), actor: httpContext.identity.actor },
          pathParam(httpContext, 'name'),
        ),
      )
    }),
  ),
]
