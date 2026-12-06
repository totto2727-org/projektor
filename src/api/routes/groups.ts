import { Effect, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import {
  addGroupMember,
  createGroup,
  deleteGroup,
  getGroup,
  listGroups,
  listMemberGroups,
  removeGroupGrant,
  removeGroupMember,
  setGroupGrant,
  updateGroup,
} from '#api/services/groups.ts'
import { serviceContext } from '#api/services/types.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'

// Per-member group membership for the members-admin screen. Registered before
// /:slug/groups/:groupId so "member-groups" isn't captured as a group id.

export const groupsRoutes = [
  workspaceRoute('GET', '/api/workspaces/:slug/groups', (httpContext) =>
    Effect.map(listGroups(serviceContext(httpContext)), (group) => jsonResponse(group)),
  ),
  workspaceRoute('POST', '/api/workspaces/:slug/groups', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await createGroup(ctx, payload), HTTP_CREATED)
    },
  }),
  workspaceRoute('GET', '/api/workspaces/:slug/member-groups', (httpContext) =>
    Effect.map(listMemberGroups(serviceContext(httpContext)), (group) => jsonResponse(group)),
  ),
  workspaceRoute('GET', '/api/workspaces/:slug/groups/:groupId', (httpContext) =>
    Effect.map(getGroup(serviceContext(httpContext), pathParam(httpContext, 'groupId')), (group) =>
      jsonResponse(group),
    ),
  ),
  workspaceRoute('PATCH', '/api/workspaces/:slug/groups/:groupId', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await updateGroup(ctx, pathParam(httpContext, 'groupId'), payload))
    },
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug/groups/:groupId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteGroup(ctx, pathParam(httpContext, 'groupId')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/groups/:groupId/members', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await addGroupMember(ctx, pathParam(httpContext, 'groupId'), payload), HTTP_CREATED)
    },
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug/groups/:groupId/members/:userId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await removeGroupMember(ctx, pathParam(httpContext, 'groupId'), pathParam(httpContext, 'userId')),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PUT', '/api/workspaces/:slug/groups/:groupId/grants', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: async (httpContext, payload) => {
      const ctx = serviceContext(httpContext)
      return jsonResponse(await setGroupGrant(ctx, pathParam(httpContext, 'groupId'), payload))
    },
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug/groups/:groupId/grants/:projectId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await removeGroupGrant(ctx, pathParam(httpContext, 'groupId'), pathParam(httpContext, 'projectId')),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
