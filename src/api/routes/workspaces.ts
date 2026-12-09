import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'
import type { HttpServerResponse } from 'effect/http'

import { coreFileRequest } from '#api/http/core-files.ts'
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
  workspaceRoute('GET', '/api/workspaces/:slug', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { workspace } = httpContext

      return jsonResponse(yield* getWorkspaceWithMembers(ctx, workspace))
    }),
  ),
  workspaceRoute('PATCH', '/api/workspaces/:slug', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* updateWorkspace(ctx, payload))
      }),
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/members', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* inviteMember(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug/members/:userId', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* removeMember(ctx, pathParam(httpContext, 'userId')))
    }),
  ),
  workspaceRoute('PATCH', '/api/workspaces/:slug/members/:userId', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* updateMemberRole(ctx, pathParam(httpContext, 'userId'), payload))
      }),
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/tokens', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const denied = requireInteractiveHuman(httpContext.identity.principal.auth, WORKSPACE_TOKEN_HUMAN_ONLY)
        if (denied) {
          return denied
        }
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* createToken(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('GET', '/api/workspaces/:slug/tokens', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* listTokens(ctx))
    }),
  ),
  workspaceRoute('DELETE', '/api/workspaces/:slug/tokens/:tokenId', (httpContext) =>
    Effect.gen(function* () {
      const denied = requireInteractiveHuman(httpContext.identity.principal.auth, WORKSPACE_TOKEN_HUMAN_ONLY)
      if (denied) {
        return denied
      }
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* revokeToken(ctx, pathParam(httpContext, 'tokenId')))
    }),
  ),
  workspaceRoute('GET', '/api/workspaces/:slug/connectors', (httpContext) =>
    Effect.gen(function* () {
      const denied = connectorsDenied(httpContext)
      if (denied) {
        return denied
      }
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* listConnectorGrants(ctx))
    }),
  ),
  workspaceRoute('DELETE', '/api/workspaces/:slug/connectors/:grantId', (httpContext) =>
    Effect.gen(function* () {
      const denied = connectorsDenied(httpContext)
      if (denied) {
        return denied
      }
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* revokeConnectorGrant(ctx, pathParam(httpContext, 'grantId')))
    }),
  ),
  workspaceRoute('DELETE', '/api/workspaces/:slug', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(
        yield* deleteWorkspace(
          ctx,
          pathParam(httpContext, 'slug'),
          httpContext.env.DEFAULT_WORKSPACE_SLUG ?? 'projektor',
        ),
      )
    }),
  ),
  workspaceRoute('GET', '/api/workspaces/:slug/brand', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { workspace } = httpContext

      return jsonResponse(yield* getWorkspaceBrand(ctx, workspace.slug))
    }),
  ),
  workspaceRoute('PATCH', '/api/workspaces/:slug/brand', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const { workspace } = httpContext
        return jsonResponse(yield* updateWorkspaceBrand(ctx, workspace.slug, payload))
      }),
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/brand/logo', (httpContext) =>
    coreFileRequest(httpContext, '/workspace-logo', httpContext.request),
  ),
  workspaceRoute('DELETE', '/api/workspaces/:slug/brand/logo', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      yield* deleteWorkspaceLogo(ctx)
      return new Response(undefined, { status: 204 })
    }),
  ),
  workspaceRoute('GET', '/api/workspaces/:slug/brand/logo', (httpContext) =>
    coreFileRequest(httpContext, '/workspace-logo'),
  ),
  workspaceRoute('GET', '/api/workspaces/:slug/mcp-info', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { workspace } = httpContext
      const { origin } = new URL(httpContext.request.url)

      return jsonResponse(yield* getWorkspaceMcpInfo(ctx, workspace, origin))
    }),
  ),
]
