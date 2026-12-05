import type { HttpServerResponse } from 'effect/http'

import { jsonBody } from '#api/http/body.ts'
import { coreFileRequest } from '#api/http/core-files.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import type { WorkspaceInput } from '#api/http/route.ts'
import { requireInteractiveHuman } from '#api/middleware/auth.ts'
import { listConnectorGrants, revokeConnectorGrant } from '#api/services/oauth.ts'
import { serviceContext } from '#api/services/types.ts'
import {
  createToken,
  deleteWorkspace,
  deleteWorkspaceLogo,
  getWorkspaceBrand,
  getWorkspaceMcpInfo,
  getWorkspaceWithMembers,
  inviteMember,
  listTokens,
  removeMember,
  revokeToken,
  updateMemberRole,
  updateWorkspace,
  updateWorkspaceBrand,
} from '#api/services/workspaces.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

// GET / and POST / are handled inline in worker.ts (no workspace context yet at that point)

/*
 * PROJ-917: workspace tokens follow the same rule as personal access tokens
 * (PROJ-903, routes/auth.ts) — minted and revoked only from an interactive human
 * session. Otherwise an agent's pk_ token or OAuth grant could mint a sibling token
 * with wider scopes than its own, and the new secret would land in an agent's
 * context. Chosen over "new scopes must be a subset of the caller's": there is no
 * machine use case for minting workspace tokens. Listing stays open to admins on any
 * credential — it returns no secrets.
 */
const WORKSPACE_TOKEN_HUMAN_ONLY =
  'Workspace tokens can only be created or revoked from a signed-in browser session, not with an API token or connected app.'

/*
 * PROJ-659. Deliberately not mirrored as MCP tools: withdrawing a credential is a
 * sensitive operation, and one a connector should not be able to perform on itself.
 *
 * The shared PUBLIC_READ_ONLY viewer is one identity for every anonymous visitor on the
 * internet and a real `viewer` member of the default workspace, so "your own grants"
 * would mean "everyone's grants" for it. It cannot consent to a grant in the first place
 * (routes/oauth.ts), which makes the list provably empty today — but that is an
 * invariant enforced two files away, and this endpoint should not depend on it.
 */
const connectorsDenied = function connectorsDenied(
  httpContext: WorkspaceInput,
): HttpServerResponse.HttpServerResponse | undefined {
  return requireInteractiveHuman(
    httpContext.identity.principal.auth,
    'Connectors are personal credentials and need a signed-in browser session, not an API token or connected app',
  )
}

export const workspacesRoutes = [
  workspaceRoute('GET', '/api/workspaces/:slug', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { workspace } = httpContext
    try {
      return jsonResponse(await getWorkspaceWithMembers(ctx, workspace))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/workspaces/:slug', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await updateWorkspace(ctx, await jsonBody(httpContext.request)))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/members', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await inviteMember(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug/members/:userId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await removeMember(ctx, pathParam(httpContext, 'userId')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/workspaces/:slug/members/:userId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await updateMemberRole(ctx, pathParam(httpContext, 'userId'), await jsonBody(httpContext.request)),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/tokens', async (httpContext) => {
    const denied = requireInteractiveHuman(httpContext.identity.principal.auth, WORKSPACE_TOKEN_HUMAN_ONLY)
    if (denied) {
      return denied
    }
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await createToken(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/workspaces/:slug/tokens', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await listTokens(ctx))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug/tokens/:tokenId', async (httpContext) => {
    const denied = requireInteractiveHuman(httpContext.identity.principal.auth, WORKSPACE_TOKEN_HUMAN_ONLY)
    if (denied) {
      return denied
    }
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await revokeToken(ctx, pathParam(httpContext, 'tokenId')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/workspaces/:slug/connectors', async (httpContext) => {
    const denied = connectorsDenied(httpContext)
    if (denied) {
      return denied
    }
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await listConnectorGrants(ctx))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug/connectors/:grantId', async (httpContext) => {
    const denied = connectorsDenied(httpContext)
    if (denied) {
      return denied
    }
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await revokeConnectorGrant(ctx, pathParam(httpContext, 'grantId')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await deleteWorkspace(
          ctx,
          pathParam(httpContext, 'slug'),
          httpContext.env.DEFAULT_WORKSPACE_SLUG ?? 'projektor',
        ),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/workspaces/:slug/brand', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { workspace } = httpContext
    try {
      return jsonResponse(await getWorkspaceBrand(ctx, workspace.slug))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/workspaces/:slug/brand', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { workspace } = httpContext
    try {
      return jsonResponse(await updateWorkspaceBrand(ctx, workspace.slug, await jsonBody(httpContext.request)))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/brand/logo', async (httpContext) =>
    coreFileRequest(httpContext, '/workspace-logo', httpContext.request),
  ),
  workspaceRoute('DELETE', '/api/workspaces/:slug/brand/logo', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      await deleteWorkspaceLogo(ctx)
      return new Response(undefined, { status: 204 })
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/workspaces/:slug/brand/logo', async (httpContext) =>
    coreFileRequest(httpContext, '/workspace-logo'),
  ),
  workspaceRoute('GET', '/api/workspaces/:slug/mcp-info', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { workspace } = httpContext
    const { origin } = new URL(httpContext.request.url)
    try {
      return jsonResponse(await getWorkspaceMcpInfo(ctx, workspace, origin))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
