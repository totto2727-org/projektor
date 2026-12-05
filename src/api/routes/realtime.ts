import { HttpServerResponse } from 'effect/http'

import { workspaceRoute, jsonResponse } from '#api/http/route.ts'
import type { WorkspaceInput } from '#api/http/route.ts'
import { HTTP_NOT_IMPLEMENTED, HTTP_UPGRADE_REQUIRED } from '#contracts/http-status.ts'
import { CORE_ACTOR_HEADER } from '#core/contract.ts'

const INTERNAL_USER_ID_HEADER = 'X-Internal-User-Id'
const INTERNAL_WORKSPACE_ID_HEADER = 'X-Internal-Workspace-Id'
const INTERNAL_ROLE_HEADER = 'X-Internal-Role'

/**
 * Build the request forwarded to the Durable Object stub.
 *
 * The private hub receives the original authentication proof. Core reauthorizes it
 * on upgrade and every message or broadcast. Legacy identity hints and any
 * client-supplied proof header are stripped before the adapter sets its own proof.
 *
 * @param {WorkspaceInput} httpContext API request context with the resolved workspace and authentication proof.
 * @returns {Request} The request to send to the workspace hub.
 */
const buildHubRequest = function buildHubRequest(httpContext: WorkspaceInput): Request {
  const headers = new Headers(httpContext.request.headers)
  headers.delete(INTERNAL_USER_ID_HEADER)
  headers.delete(INTERNAL_WORKSPACE_ID_HEADER)
  headers.delete(INTERNAL_ROLE_HEADER)
  headers.delete(CORE_ACTOR_HEADER)

  const { workspace } = httpContext

  headers.set(CORE_ACTOR_HEADER, JSON.stringify(httpContext.identity.actor))
  headers.set(INTERNAL_WORKSPACE_ID_HEADER, workspace.id)

  return new Request(httpContext.request.url, {
    method: httpContext.request.method,
    headers,
  })
}

// GET /api/workspaces/:slug/realtime
// Opens an opt-in WebSocket connection to the workspace's Durable Object hub.

// GET /api/realtime (workspace resolved via header or fallback query param)

export const realtimeRoutes = [
  workspaceRoute('GET', '/api/workspaces/:slug/realtime', async (httpContext) => {
    if (!httpContext.env.WORKSPACE_HUB) {
      return jsonResponse(
        {
          error:
            'Realtime WebSockets are not enabled on this instance. Configure WORKSPACE_HUB in wrangler.toml to enable.',
        },
        HTTP_NOT_IMPLEMENTED,
      )
    }

    const upgradeHeader = httpContext.request.headers.get('Upgrade') ?? undefined
    if (upgradeHeader !== 'websocket') {
      return HttpServerResponse.text('Expected Upgrade: websocket', { status: HTTP_UPGRADE_REQUIRED })
    }

    const { workspace } = httpContext
    const id = httpContext.env.WORKSPACE_HUB.idFromName(workspace.id)
    const stub = httpContext.env.WORKSPACE_HUB.get(id)

    return stub.fetch(buildHubRequest(httpContext))
  }),
  workspaceRoute('GET', '/api/realtime', async (httpContext) => {
    if (!httpContext.env.WORKSPACE_HUB) {
      return jsonResponse(
        {
          error:
            'Realtime WebSockets are not enabled on this instance. Configure WORKSPACE_HUB in wrangler.toml to enable.',
        },
        HTTP_NOT_IMPLEMENTED,
      )
    }

    const upgradeHeader = httpContext.request.headers.get('Upgrade') ?? undefined
    if (upgradeHeader !== 'websocket') {
      return HttpServerResponse.text('Expected Upgrade: websocket', { status: HTTP_UPGRADE_REQUIRED })
    }

    const { workspace } = httpContext
    const id = httpContext.env.WORKSPACE_HUB.idFromName(workspace.id)
    const stub = httpContext.env.WORKSPACE_HUB.get(id)

    return stub.fetch(buildHubRequest(httpContext))
  }),
]
