import { Predicate, String } from 'effect'

import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { firstQueryValues, workspaceRoute, pathParam, jsonResponse } from '#api/http/route.ts'
import { claimIssue, listIssueLeases, releaseIssue } from '#api/services/issue-leases.ts'
import {
  createIssue,
  deleteIssue,
  getIssue,
  getIssuesBatch,
  getPrioritizedIssues,
  listIssues,
  searchIssues,
  updateIssue,
} from '#api/services/issues.ts'
import { serviceContext } from '#api/services/types.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'
import { ISSUE_REF_PATTERN } from '#contracts/issue-ref.ts'

const readLeaseAgentId = async function readLeaseAgentId(request: Request): Promise<unknown> {
  if (Predicate.isNullish(request.body)) {
    return undefined
  }
  const body = await jsonBody(request)
  if (!Predicate.isObject(body) || Array.isArray(body)) {
    throw new ValidationError(validationIssues(['Request body must be an object'], {}))
  }
  return 'agentId' in body ? body.agentId : undefined
}

// PROJ-931: batch fetch for triage (MCP: get_issues). Registered before "/:id" so
// "batch" is never captured as an issue id/ref.

// Note: PATCH now accepts `assigneeId` (camelCase) instead of `assignee_id`.

// Issue leasing for parallel agents (PROJ-184)

export const issuesRoutes = [
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const {
      status,
      statusId,
      statusIds,
      category,
      priority,
      priorities,
      project: projectId,
      assignee,
      parentId,
      noParent,
      typeId,
      excludeTypeIds,
      sprintId,
      cfKey,
      cfOp,
      cfValue,
      completedAfter,
      completedBefore,
      updatedAfter,
      updatedBefore,
      needsAudit,
      includeRollups,
      includeBody,
      cursor,
      limit,
    } = firstQueryValues(httpContext)
    try {
      return jsonResponse(
        await listIssues(ctx, {
          status,
          statusId,
          statusIds,
          category,
          priority,
          priorities,
          projectId,
          assignee,
          parentId,
          noParent,
          typeId,
          excludeTypeIds,
          sprintId,
          cfKey,
          cfOp,
          cfValue,
          completedAfter,
          completedBefore,
          updatedAfter,
          updatedBefore,
          needsAudit,
          includeRollups,
          includeBody,
          cursor,
          limit,
        }),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/prioritized', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { limit, includeBacklog, excludeClaimed, includeNotReady, projectId } = firstQueryValues(httpContext)
    try {
      return jsonResponse(
        await getPrioritizedIssues(ctx, {
          limit: Predicate.isNotNullish(limit) ? Number(limit) : undefined,
          includeBacklog: Predicate.isNotNullish(includeBacklog) ? includeBacklog !== 'false' : undefined,
          excludeClaimed: Predicate.isNotNullish(excludeClaimed) ? excludeClaimed === 'true' : undefined,
          includeNotReady: Predicate.isNotNullish(includeNotReady) ? includeNotReady === 'true' : undefined,
          projectId,
        }),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/search', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { q, projectId, limit } = firstQueryValues(httpContext)
    try {
      return jsonResponse(
        await searchIssues(ctx, {
          query: q,
          projectId,
          limit: Predicate.isNotNullish(limit) && String.isNonEmpty(limit) ? Number(limit) : undefined,
        }),
      )
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/batch', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { refs, ids, includeBody } = firstQueryValues(httpContext)
    try {
      return jsonResponse(await getIssuesBatch(ctx, { refs, ids, includeBody }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const param = pathParam(httpContext, 'id')
    // Accept KEY-NUMBER refs (e.g. PROJ-42) as well as UUIDs
    const input = ISSUE_REF_PATTERN.test(param) ? { ref: param } : { id: param }
    try {
      return jsonResponse(await getIssue(ctx, input))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/issues', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await createIssue(ctx, await jsonBody(httpContext.request)), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('PATCH', '/api/issues/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await updateIssue(ctx, pathParam(httpContext, 'id'), await jsonBody(httpContext.request)))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('DELETE', '/api/issues/:id', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      return jsonResponse(await deleteIssue(ctx, pathParam(httpContext, 'id')))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/issues/:id/claim', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const agentId = await readLeaseAgentId(httpContext.request)
      return jsonResponse(await claimIssue(ctx, { issueId: pathParam(httpContext, 'id'), agentId }), HTTP_CREATED)
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute('POST', '/api/issues/:id/release', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    try {
      const agentId = await readLeaseAgentId(httpContext.request)
      return jsonResponse(await releaseIssue(ctx, { issueId: pathParam(httpContext, 'id'), agentId }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/:id/leases', async (httpContext) => {
    const ctx = serviceContext(httpContext)
    const { includeStale } = firstQueryValues(httpContext)
    try {
      return jsonResponse(await listIssueLeases(ctx, { issueId: pathParam(httpContext, 'id'), includeStale }))
    } catch (caughtError) {
      return serviceErrToResponse(caughtError)
    }
  }),
]
