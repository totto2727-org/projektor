import { Effect, Predicate, String, Schema } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { firstQueryValues, workspaceRoute, pathParam, jsonResponse, optionalJsonObject } from '#api/http/route.ts'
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
import { HTTP_CREATED } from '#contracts/http-status.ts'
import { ISSUE_REF_PATTERN } from '#contracts/issue-ref.ts'

// PROJ-931: batch fetch for triage (MCP: get_issues). Registered before "/:id" so
// "batch" is never captured as an issue id/ref.

// Note: PATCH now accepts `assigneeId` (camelCase) instead of `assignee_id`.

// Issue leasing for parallel agents (PROJ-184)

export const issuesRoutes = [
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues', (httpContext) =>
    Effect.gen(function* () {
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

      return jsonResponse(
        yield* listIssues(ctx, {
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
    }),
  ),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/prioritized', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { limit, includeBacklog, excludeClaimed, includeNotReady, projectId } = firstQueryValues(httpContext)

      return jsonResponse(
        yield* getPrioritizedIssues(ctx, {
          limit: Predicate.isNotNullish(limit) ? Number(limit) : undefined,
          includeBacklog: Predicate.isNotNullish(includeBacklog) ? includeBacklog !== 'false' : undefined,
          excludeClaimed: Predicate.isNotNullish(excludeClaimed) ? excludeClaimed === 'true' : undefined,
          includeNotReady: Predicate.isNotNullish(includeNotReady) ? includeNotReady === 'true' : undefined,
          projectId,
        }),
      )
    }),
  ),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/search', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { q, projectId, limit } = firstQueryValues(httpContext)

      return jsonResponse(
        yield* searchIssues(ctx, {
          query: q,
          projectId,
          limit: Predicate.isNotNullish(limit) && String.isNonEmpty(limit) ? Number(limit) : undefined,
        }),
      )
    }),
  ),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/batch', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { refs, ids, includeBody } = firstQueryValues(httpContext)

      return jsonResponse(yield* getIssuesBatch(ctx, { refs, ids, includeBody }))
    }),
  ),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const param = pathParam(httpContext, 'id')
      // Accept KEY-NUMBER refs (e.g. PROJ-42) as well as UUIDs
      const input = ISSUE_REF_PATTERN.test(param) ? { ref: param } : { id: param }

      return jsonResponse(yield* getIssue(ctx, input))
    }),
  ),
  workspaceRoute('POST', '/api/issues', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* createIssue(ctx, payload), HTTP_CREATED)
      }),
  }),
  workspaceRoute('PATCH', '/api/issues/:id', {
    payload: HttpServerRequest.schemaBodyJson(Schema.JsonObject),
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        return jsonResponse(yield* updateIssue(ctx, pathParam(httpContext, 'id'), payload))
      }),
  }),
  workspaceRoute('DELETE', '/api/issues/:id', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)

      return jsonResponse(yield* deleteIssue(ctx, pathParam(httpContext, 'id')))
    }),
  ),
  workspaceRoute('POST', '/api/issues/:id/claim', {
    payload: optionalJsonObject,
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const agentId = payload?.agentId
        return jsonResponse(yield* claimIssue(ctx, { issueId: pathParam(httpContext, 'id'), agentId }), HTTP_CREATED)
      }),
  }),
  workspaceRoute('POST', '/api/issues/:id/release', {
    payload: optionalJsonObject,
    handle: (httpContext, payload) =>
      Effect.gen(function* () {
        const ctx = serviceContext(httpContext)
        const agentId = payload?.agentId
        return jsonResponse(yield* releaseIssue(ctx, { issueId: pathParam(httpContext, 'id'), agentId }))
      }),
  }),
  workspaceRoute({ method: 'GET', conditional: true }, '/api/issues/:id/leases', (httpContext) =>
    Effect.gen(function* () {
      const ctx = serviceContext(httpContext)
      const { includeStale } = firstQueryValues(httpContext)

      return jsonResponse(yield* listIssueLeases(ctx, { issueId: pathParam(httpContext, 'id'), includeStale }))
    }),
  ),
]
