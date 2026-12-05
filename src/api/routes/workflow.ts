import { Array } from 'effect'
import { makeCoreClient } from 'projektor/core-client'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { authenticatedRoute, jsonResponse } from '#api/http/route.ts'
import { getWorkflow } from '#api/services/workflow.ts'
import { hasSingleItem } from '#contracts/item-count.ts'

const workflowVersionParameter = function workflowVersionParameter(values: string[]): string | string[] | undefined {
  if (Array.isArrayEmpty(values)) {
    return undefined
  }
  return hasSingleItem(values) ? values[0] : values
}

export const workflowRoutes = [
  authenticatedRoute('GET', '/api/workflow', async (httpContext) => {
    try {
      /*
       * Normally a single string; a repeated `?ifVersion=` is passed through as an
       * array so the service's Zod schema rejects it as an invalid type (400), the
       * same as MCP's `ifVersion` failing to type-check as a string.
       */
      const ifVersion = workflowVersionParameter(httpContext.url.searchParams.getAll('ifVersion'))
      return jsonResponse(
        await getWorkflow(
          { core: makeCoreClient(httpContext.env.CORE), actor: httpContext.identity.actor },
          { ifVersion },
        ),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
