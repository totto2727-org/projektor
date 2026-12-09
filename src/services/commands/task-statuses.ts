import { Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith, decodeEntityId } from '#contracts/inputs/common.ts'
import { CreateTaskStatusSchema, UpdateTaskStatusSchema } from '#contracts/inputs/task-statuses.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { SQLITE_FALSE, SQLITE_TRUE } from '#db'
import { SQL_NULL, buildUpdateSet, d1Commands, prepareDynamicD1Statement, runD1Query, sqlNullable } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'
import { listTaskStatuses as queryStatuses } from '#services/task-statuses.ts'
import type { TaskStatusRow } from '#services/task-statuses.ts'

import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { buildCloseIssueReviewTargetsStatement } from './review-targets.ts'
import clearDefaultTaskStatusesQuery from './sql/clear-default-task-statuses.sql'
import deleteTaskStatusQuery from './sql/delete-task-status.sql'
import findDefaultTaskStatusQuery from './sql/find-default-task-status.sql'
import findIssueByStatusIdQuery from './sql/find-issue-by-status-id.sql'
import findTaskStatusByIdQuery from './sql/find-task-status-by-id.sql'
import findTaskStatusByKeyQuery from './sql/find-task-status-by-key.sql'
import findTaskStatusIdByKeyQuery from './sql/find-task-status-id-by-key.sql'
import insertDefaultTaskStatusQuery from './sql/insert-default-task-status.sql'
import insertTaskStatusQuery from './sql/insert-task-status.sql'
import resyncIssuesStatusCategoryQuery from './sql/resync-issues-status-category.sql'
import type { ServiceCtx } from './types.ts'
import { createWorkspaceCatalogCache } from './workspace-catalog-cache.ts'

const INITIAL_TASK_POSITION = 0

const taskStatusesCache = createWorkspaceCatalogCache('task-statuses:v2', queryStatuses)
const decodeCreateTaskStatus = Schema.decodeUnknownResult(CreateTaskStatusSchema)
const decodeUpdateTaskStatus = Schema.decodeUnknownResult(UpdateTaskStatusSchema)

export const listTaskStatuses = function listTaskStatuses(ctx: ServiceCtx): Effect.Effect<TaskStatusRow[], unknown> {
  return taskStatusesCache.list(ctx)
}

interface CreatedTaskStatus {
  id: string
  key: string
  name: string
}

export const createTaskStatus = Effect.fn('createTaskStatus')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<CreatedTaskStatus, unknown, SecureRandom.SecureRandom> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const { key, name, category, color, position, isDefault, isReviewStep } = yield* decodeEffectWith(
    decodeCreateTaskStatus,
    raw,
  )

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findTaskStatusIdByKeyQuery, {
    key,
    workspaceId: ctx.workspaceId,
  })
  if (existing) {
    return yield* Effect.fail(new ConflictError(`Task status key '${key}' already exists`))
  }

  if (isDefault === true) {
    yield* commands.run(clearDefaultTaskStatusesQuery, {
      workspaceId: ctx.workspaceId,
    })
  }

  const id = yield* commandUuid
  yield* commands.run(insertTaskStatusQuery, {
    category,
    color: sqlNullable(color),
    id,
    isDefault: isDefault === true ? SQLITE_TRUE : SQLITE_FALSE,
    isReviewStep: isReviewStep === true ? SQLITE_TRUE : SQLITE_FALSE,
    key,
    name,
    position: position ?? INITIAL_TASK_POSITION,
    workspaceId: ctx.workspaceId,
  })

  yield* Effect.promise(async () => taskStatusesCache.invalidate(ctx))
  return { id, key, name }
}, Effect.uninterruptible)

type TaskStatusUpdateData = typeof UpdateTaskStatusSchema.Type

const buildTaskStatusUpdateStatement = (
  { clear, isDefault, isReviewStep, name, category, color, position }: TaskStatusUpdateData,
  id: string,
  workspaceId: string,
): SqlPredicate | undefined => {
  const setClause = buildUpdateSet([
    ['name', name],
    ['category', category],
    ['color', Predicate.isNotNullish(clear) ? SQL_NULL : color],
    ['position', position],
    ['is_default', Predicate.isNotNullish(isDefault) ? Number(isDefault) : undefined],
    ['is_review_step', Predicate.isNotNullish(isReviewStep) ? Number(isReviewStep) : undefined],
  ])
  return setClause
    ? {
        params: [...setClause.params, id, workspaceId],
        sql: `UPDATE task_statuses SET ${setClause.sql} WHERE id = ? AND workspace_id = ?`,
      }
    : undefined
}

export const updateTaskStatus = Effect.fn('updateTaskStatus')(function* (
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const data = yield* decodeEffectWith(decodeUpdateTaskStatus, raw)
  const commands = d1Commands(ctx.db)

  const existing = yield* commands.run(findTaskStatusByIdQuery, {
    id,
    workspaceId: ctx.workspaceId,
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Task status not found'))
  }

  const updateStatement = buildTaskStatusUpdateStatement(data, id, ctx.workspaceId)
  if (updateStatement) {
    /*
     * PROJ-849: a status's category can change after issues already reference it by
     * status_id — re-sync issues.status_category for every issue on this status in the
     * same batch as the status update, so the two never drift.
     */
    const categoryChanged = Predicate.isNotNullish(data.category) && data.category !== existing.category
    if (categoryChanged) {
      const clearDefaults =
        data.isDefault === true
          ? [yield* commands.prepare(clearDefaultTaskStatusesQuery, { workspaceId: ctx.workspaceId })]
          : []
      const issuesResync = yield* commands.prepare(resyncIssuesStatusCategoryQuery, {
        statusCategory: data.category,
        statusId: id,
        workspaceId: ctx.workspaceId,
      })
      yield* commands.batch([
        ...clearDefaults,
        prepareDynamicD1Statement(ctx.db, updateStatement),
        issuesResync,
        buildCloseIssueReviewTargetsStatement(ctx, { statusId: id }),
      ])
    } else if (data.isDefault === true) {
      const clearStmt = yield* commands.prepare(clearDefaultTaskStatusesQuery, { workspaceId: ctx.workspaceId })
      yield* commands.batch([clearStmt, prepareDynamicD1Statement(ctx.db, updateStatement)])
    } else {
      yield* commands.runDynamic(updateStatement)
    }
  }

  yield* Effect.promise(async () => taskStatusesCache.invalidate(ctx))
  return { ok: true }
}, Effect.uninterruptible)

export const deleteTaskStatus = Effect.fn('deleteTaskStatus')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* decodeEffectWith(decodeEntityId, id)
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }

  const commands = d1Commands(ctx.db)
  const row = yield* commands.run(findTaskStatusByIdQuery, {
    id,
    workspaceId: ctx.workspaceId,
  })
  if (!row) {
    return yield* Effect.fail(new NotFoundError('Task status not found'))
  }
  if (row.isDefault === SQLITE_TRUE) {
    return yield* Effect.fail(new ConflictError('Cannot delete the default task status'))
  }

  const inUse = yield* commands.run(findIssueByStatusIdQuery, {
    statusId: id,
    workspaceId: ctx.workspaceId,
  })
  if (inUse) {
    return yield* Effect.fail(new ConflictError('Task status is in use by one or more issues'))
  }

  yield* commands.run(deleteTaskStatusQuery, { id, workspaceId: ctx.workspaceId })

  yield* Effect.promise(async () => taskStatusesCache.invalidate(ctx))
  return { ok: true }
}, Effect.uninterruptible)

export const buildDefaultTaskStatusStatements = Effect.fn('buildDefaultTaskStatusStatements')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<D1PreparedStatement[], unknown, SecureRandom.SecureRandom> {
  const defaults = [
    {
      key: 'backlog',
      name: 'Backlog',
      category: 'todo',
      position: 1,
      isDefault: 1,
      isReviewStep: 0,
    },
    { key: 'todo', name: 'Todo', category: 'todo', position: 2, isDefault: 0, isReviewStep: 0 },
    {
      key: 'in_progress',
      name: 'In Progress',
      category: 'in_progress',
      position: 3,
      isDefault: 0,
      isReviewStep: 0,
    },
    {
      key: 'in_review',
      name: 'In Review',
      category: 'in_progress',
      position: 4,
      isDefault: 0,
      isReviewStep: 1,
    },
    { key: 'done', name: 'Done', category: 'done', position: 5, isDefault: 0, isReviewStep: 0 },
    {
      key: 'cancelled',
      name: 'Cancelled',
      category: 'cancelled',
      position: 6,
      isDefault: 0,
      isReviewStep: 0,
    },
  ] as const
  const commands = d1Commands(db)
  return yield* Effect.forEach(defaults, (selectedStatus) =>
    Effect.flatMap(commandUuid, (id) =>
      commands.prepare(insertDefaultTaskStatusQuery, {
        category: selectedStatus.category,
        id,
        isDefault: selectedStatus.isDefault,
        isReviewStep: selectedStatus.isReviewStep,
        key: selectedStatus.key,
        name: selectedStatus.name,
        position: selectedStatus.position,
        workspaceId,
      }),
    ),
  )
})

export const seedDefaultTaskStatuses = Effect.fn('seedDefaultTaskStatuses')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const statements = yield* buildDefaultTaskStatusStatements(db, workspaceId)
  yield* d1Commands(db).batch(statements)
})

interface ResolvedStatus {
  id?: string
  key: string
  category?: string
  isReviewStep: boolean
}

const statusFromLegacyKey = (key: string): ResolvedStatus => ({ key, isReviewStep: key === 'in_review' })

const statusFromRow = (
  row: Readonly<{ id: string; key: string; category: string; isReviewStep: number }>,
): ResolvedStatus => ({
  category: row.category,
  id: row.id,
  isReviewStep: row.isReviewStep === SQLITE_TRUE,
  key: row.key,
})

export const resolveStatus = async function resolveStatus(
  ctx: ServiceCtx,
  { statusId, legacyStatus, legacyOnly }: { statusId?: string; legacyStatus?: string; legacyOnly?: boolean },
): Promise<ResolvedStatus> {
  if (legacyOnly === true) {
    return statusFromLegacyKey(isNonEmptyText(legacyStatus) ? legacyStatus : 'backlog')
  }

  if (isNonEmptyText(statusId)) {
    const found = await runD1Query(ctx.db, findTaskStatusByIdQuery, { id: statusId, workspaceId: ctx.workspaceId })
    if (!found) {
      throw new ValidationError(validationIssues(['Task status not found in this workspace']))
    }
    return statusFromRow(found)
  }
  if (isNonEmptyText(legacyStatus)) {
    const found = await runD1Query(ctx.db, findTaskStatusByKeyQuery, {
      key: legacyStatus,
      workspaceId: ctx.workspaceId,
    })
    return found ? statusFromRow(found) : statusFromLegacyKey(legacyStatus)
  }
  const def = await runD1Query(ctx.db, findDefaultTaskStatusQuery, { workspaceId: ctx.workspaceId })
  return def ? statusFromRow(def) : statusFromLegacyKey('backlog')
}
