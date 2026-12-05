import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { firstQueryValues, workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import {
  endAgent,
  finishWork,
  heartbeatAgent,
  listActiveAgents,
  registerAgent,
  startWork,
} from '#api/services/agents.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

// PROJ-929: REST parity for the start_work/finish_work MCP tools.

export const agentsRoutes = [
  workspaceRoute('POST', '/api/agents/start-work', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await startWork(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/agents/finish-work', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await finishWork(ctx, await jsonBody(httpContext.request)))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/agents', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { issueId, projectId, includeStale } = firstQueryValues(httpContext)
    try {
      return jsonResponse(await listActiveAgents(ctx, { issueId, projectId, includeStale }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/agents', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await registerAgent(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/agents/:id/heartbeat', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await heartbeatAgent(ctx, { id: pathParam(httpContext, 'id') }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/agents/:id/end', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await endAgent(ctx, { id: pathParam(httpContext, 'id') }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
