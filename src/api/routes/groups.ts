import { jsonBody } from '#api/http/body.ts'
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
  workspaceRoute('GET', '/api/workspaces/:slug/groups', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await listGroups(ctx))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/groups', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await createGroup(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/workspaces/:slug/member-groups', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await listMemberGroups(ctx))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('GET', '/api/workspaces/:slug/groups/:groupId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await getGroup(ctx, pathParam(httpContext, 'groupId')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/workspaces/:slug/groups/:groupId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await updateGroup(ctx, pathParam(httpContext, 'groupId'), await jsonBody(httpContext.request)),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/workspaces/:slug/groups/:groupId', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteGroup(ctx, pathParam(httpContext, 'groupId')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/workspaces/:slug/groups/:groupId/members', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await addGroupMember(ctx, pathParam(httpContext, 'groupId'), await jsonBody(httpContext.request)),
        HTTP_CREATED,
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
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
  workspaceRoute('PUT', '/api/workspaces/:slug/groups/:groupId/grants', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(
        await setGroupGrant(ctx, pathParam(httpContext, 'groupId'), await jsonBody(httpContext.request)),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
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
