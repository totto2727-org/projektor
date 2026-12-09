import { Array, Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith, decodeEntityId } from '#contracts/inputs/common.ts'
import {
  CreateSprintSchema,
  ListSprintsSchema,
  MoveIssuesToSprintSchema,
  UpdateSprintSchema,
} from '#contracts/inputs/sprints.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { SQL_NULL, buildUpdateSet, d1Queries, runDynamicD1Run, sqlNullable } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'
import type { DataQueryError } from '#services/errors.ts'
import * as sprintQueries from '#services/sprints.ts'
import type { Sprint } from '#services/sprints.ts'

import { canWriteProject, effectiveProjectRole, hasProjectAccess, isWorkspaceAdmin } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import completeSprintQuery from './sql/complete-sprint.sql'
import deleteSprintQuery from './sql/delete-sprint.sql'
import findForeignIssuesForSprintQuery from './sql/find-foreign-issues-for-sprint.sql'
import findProjectInWorkspaceQuery from './sql/find-project-in-workspace.sql'
import findSprintProjectAndStatusQuery from './sql/find-sprint-project-and-status.sql'
import insertSprintQuery from './sql/insert-sprint.sql'
import moveIssuesToSprintQuery from './sql/move-issues-to-sprint.sql'
import unassignSprintIssuesQuery from './sql/unassign-sprint-issues.sql'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-311: sprints inherit their project's visibility. Reads on an ungranted
 * project 404/return empty; writes need a member/admin grant (owner/admin bypass).
 */
const requireSprintProjectWrite = Effect.fn('requireSprintProjectWrite')(function* (
  ctx: ServiceCtx,
  projectId: string,
): Effect.fn.Return<void, ForbiddenError | NotFoundError> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  const role = yield* Effect.promise(async () => effectiveProjectRole(ctx, projectId))
  if (Predicate.isNullish(role)) {
    yield* Effect.fail(new NotFoundError('Sprint not found'))
    return
  }
  if (!canWriteProject(role)) {
    yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
})

const decodeListSprints = Schema.decodeUnknownResult(ListSprintsSchema)
const decodeCreateSprint = Schema.decodeUnknownResult(CreateSprintSchema)
const decodeUpdateSprint = Schema.decodeUnknownResult(UpdateSprintSchema)
const decodeMoveIssuesToSprint = Schema.decodeUnknownResult(MoveIssuesToSprintSchema)

export const listSprints = Effect.fn('listSprints')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ items: Sprint[] }, DataQueryError | ValidationError> {
  const { projectId } = yield* decodeEffectWith(decodeListSprints, raw)

  if (!isWorkspaceAdmin(ctx.role)) {
    const role = yield* Effect.promise(async () => effectiveProjectRole(ctx, projectId))
    if (Predicate.isNullish(role)) {
      return { items: [] }
    }
  }

  const items = yield* sprintQueries.listSprints(ctx.db, ctx.workspaceId, { projectId })

  return { items }
})

export const getSprint = Effect.fn('getSprint')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<Sprint, DataQueryError | NotFoundError> {
  const sprint = yield* sprintQueries.findSprintById(ctx.db, ctx.workspaceId, id)

  if (!sprint) {
    return yield* Effect.fail(new NotFoundError('Sprint not found'))
  }
  if (!(yield* Effect.promise(async () => hasProjectAccess(ctx, sprint.projectId)))) {
    return yield* Effect.fail(new NotFoundError('Sprint not found'))
  }
  return sprint
})

export const createSprint = Effect.fn('createSprint')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ id: string }, unknown, SecureRandom.SecureRandom> {
  const { projectId, name, goal, startDate, endDate } = yield* decodeEffectWith(decodeCreateSprint, raw)

  const queries = d1Queries(ctx.db)
  const project = yield* queries.run('createSprint.findProject', findProjectInWorkspaceQuery, {
    projectId,
    workspaceId: ctx.workspaceId,
  })
  if (!project) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }
  yield* requireSprintProjectWrite(ctx, projectId)

  const id = yield* commandUuid
  const now = currentEpochSeconds()

  yield* queries.run('createSprint.insert', insertSprintQuery, {
    createdAt: now,
    endDate: sqlNullable(endDate),
    goal: sqlNullable(goal),
    id,
    name,
    projectId,
    startDate: sqlNullable(startDate),
    status: 'planned',
    updatedAt: now,
    workspaceId: ctx.workspaceId,
  })

  return { id }
}, Effect.uninterruptible)

const buildSprintUpdateStatement = (
  { clear, name, goal, status, startDate, endDate }: typeof UpdateSprintSchema.Type,
  target: Readonly<{ id: string; now: number; workspaceId: string }>,
): SqlPredicate | undefined => {
  const clearFields = new Set<string>(clear)
  const setClause = buildUpdateSet([
    ['name', name],
    ['goal', clearFields.has('goal') ? SQL_NULL : goal],
    ['status', status],
    ['start_date', clearFields.has('startDate') ? SQL_NULL : startDate],
    ['end_date', clearFields.has('endDate') ? SQL_NULL : endDate],
    ['updated_at', target.now],
  ])
  return setClause
    ? {
        params: [...setClause.params, target.id, target.workspaceId],
        sql: `UPDATE sprints SET ${setClause.sql} WHERE id = ? AND workspace_id = ?`,
      }
    : undefined
}

const requireWritableSprintProject = Effect.fn('requireWritableSprintProject')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<string, DataQueryError | ForbiddenError | NotFoundError> {
  const existing = yield* d1Queries(ctx.db).run('sprints.findExisting', findSprintProjectAndStatusQuery, {
    id,
    workspaceId: ctx.workspaceId,
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Sprint not found'))
  }
  yield* requireSprintProjectWrite(ctx, existing.projectId)
  return existing.projectId
})

export const updateSprint = Effect.fn('updateSprint')(function* (
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const data = yield* decodeEffectWith(decodeUpdateSprint, raw)

  yield* requireWritableSprintProject(ctx, id)

  const updateStatement = buildSprintUpdateStatement(data, {
    id,
    now: currentEpochSeconds(),
    workspaceId: ctx.workspaceId,
  })
  if (updateStatement) {
    yield* runDynamicD1Run(ctx.db, 'updateSprint.update', updateStatement)
  }

  return { ok: true }
}, Effect.uninterruptible)

export const completeSprint = Effect.fn('completeSprint')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* decodeEffectWith(decodeEntityId, id)
  const queries = d1Queries(ctx.db)
  const sprint = yield* queries.run('completeSprint.find', findSprintProjectAndStatusQuery, {
    id,
    workspaceId: ctx.workspaceId,
  })

  if (!sprint) {
    return yield* Effect.fail(new NotFoundError('Sprint not found'))
  }
  yield* requireSprintProjectWrite(ctx, sprint.projectId)
  if (sprint.status !== 'active') {
    return yield* Effect.fail(new ValidationError(validationIssues(['Only active sprints can be completed'])))
  }

  yield* queries.run('completeSprint.update', completeSprintQuery, {
    id,
    updatedAt: currentEpochSeconds(),
    workspaceId: ctx.workspaceId,
  })

  return { ok: true }
}, Effect.uninterruptible)

export const deleteSprint = Effect.fn('deleteSprint')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* decodeEffectWith(decodeEntityId, id)
  yield* requireWritableSprintProject(ctx, id)

  const queries = d1Queries(ctx.db)
  yield* queries.run('deleteSprint.unassignIssues', unassignSprintIssuesQuery, {
    sprintId: id,
    workspaceId: ctx.workspaceId,
  })
  yield* queries.run('deleteSprint.delete', deleteSprintQuery, {
    id,
    workspaceId: ctx.workspaceId,
  })

  return { ok: true }
}, Effect.uninterruptible)

export const moveIssuesToSprint = Effect.fn('moveIssuesToSprint')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean; count: number }, unknown> {
  const { issueIds: rawIssueIds, sprintId } = yield* decodeEffectWith(decodeMoveIssuesToSprint, raw)
  const issueIds = [...rawIssueIds]

  const projectId = yield* requireWritableSprintProject(ctx, sprintId)

  const queries = d1Queries(ctx.db)
  const issueIdsJson = JSON.stringify(issueIds)
  const foreignIssue = yield* queries.run('moveIssuesToSprint.checkForeign', findForeignIssuesForSprintQuery, {
    issueIdsJson,
    projectId,
    workspaceId: ctx.workspaceId,
  })
  if (foreignIssue) {
    return yield* Effect.fail(new NotFoundError(`Issue not found: ${foreignIssue.id}`))
  }

  if (Array.isArrayNonEmpty(issueIds)) {
    yield* queries.run('moveIssuesToSprint.update', moveIssuesToSprintQuery, {
      issueIdsJson,
      sprintId,
      updatedAt: currentEpochSeconds(),
      workspaceId: ctx.workspaceId,
    })
  }

  return fieldsInOrder([
    ['ok', true],
    ['count', issueIds.length],
  ])
}, Effect.uninterruptible)
