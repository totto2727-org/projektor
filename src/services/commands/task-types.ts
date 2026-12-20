import { Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith, decodeEntityId } from '#contracts/inputs/common.ts'
import { CreateTaskTypeSchema, UpdateTaskTypeSchema } from '#contracts/inputs/task-types.ts'
import { SQLITE_FALSE, SQLITE_TRUE } from '#db'
import { SQL_NULL, buildUpdateSet, d1Commands, prepareDynamicD1Statement, sqlNullable } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'
import { listTaskTypes as queryTypes } from '#services/task-types.ts'
import type { TaskTypeRow } from '#services/task-types.ts'

import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError } from './errors.ts'
import clearDefaultTaskTypesQuery from './sql/clear-default-task-types.sql'
import deleteTaskTypeQuery from './sql/delete-task-type.sql'
import findIssueByTypeIdQuery from './sql/find-issue-by-type-id.sql'
import findTaskTypeIdByKeyQuery from './sql/find-task-type-id-by-key.sql'
import findTaskTypeIdQuery from './sql/find-task-type-id.sql'
import insertDefaultTaskTypeQuery from './sql/insert-default-task-type.sql'
import insertTaskTypeQuery from './sql/insert-task-type.sql'
import type { ServiceCtx } from './types.ts'
import { createWorkspaceCatalogCache } from './workspace-catalog-cache.ts'

const INITIAL_TASK_POSITION = 0

const taskTypesCache = createWorkspaceCatalogCache('task-types:v2', queryTypes)
const decodeCreateTaskType = Schema.decodeUnknownResult(CreateTaskTypeSchema)
const decodeUpdateTaskType = Schema.decodeUnknownResult(UpdateTaskTypeSchema)

const buildTaskTypeUpdateStatement = (
  { clear, isDefault, name, color, icon, position }: typeof UpdateTaskTypeSchema.Type,
  id: string,
  workspaceId: string,
): SqlPredicate | undefined => {
  const clearFields = new Set<string>(clear)
  const setClause = buildUpdateSet([
    ['name', name],
    ['color', clearFields.has('color') ? SQL_NULL : color],
    ['icon', clearFields.has('icon') ? SQL_NULL : icon],
    ['position', position],
    ['is_default', Predicate.isNotNullish(isDefault) ? Number(isDefault) : undefined],
  ])
  return setClause
    ? {
        params: [...setClause.params, id, workspaceId],
        sql: `UPDATE task_types SET ${setClause.sql} WHERE id = ? AND workspace_id = ?`,
      }
    : undefined
}

export const listTaskTypes = function listTaskTypes(ctx: ServiceCtx): Effect.Effect<TaskTypeRow[], unknown> {
  return taskTypesCache.list(ctx)
}

interface CreatedTaskType {
  id: string
  key: string
  name: string
}

export const createTaskType = Effect.fn('createTaskType')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<CreatedTaskType, unknown, SecureRandom.SecureRandom> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const { key, name, color, icon, position, isDefault } = yield* decodeEffectWith(decodeCreateTaskType, raw)

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findTaskTypeIdByKeyQuery, {
    key,
    workspaceId: ctx.workspaceId,
  })
  if (existing) {
    return yield* Effect.fail(new ConflictError(`Task type key '${key}' already exists`))
  }

  if (isDefault === true) {
    yield* commands.run(clearDefaultTaskTypesQuery, { workspaceId: ctx.workspaceId })
  }

  const id = yield* commandUuid
  yield* commands.run(insertTaskTypeQuery, {
    color: sqlNullable(color),
    icon: sqlNullable(icon),
    id,
    isDefault: isDefault === true ? SQLITE_TRUE : SQLITE_FALSE,
    key,
    name,
    position: position ?? INITIAL_TASK_POSITION,
    workspaceId: ctx.workspaceId,
  })

  yield* Effect.promise(async () => taskTypesCache.invalidate(ctx))
  return { id, key, name }
}, Effect.uninterruptible)

export const updateTaskType = Effect.fn('updateTaskType')(function* (
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const data = yield* decodeEffectWith(decodeUpdateTaskType, raw)
  const updateStatement = buildTaskTypeUpdateStatement(data, id, ctx.workspaceId)

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findTaskTypeIdQuery, {
    id,
    workspaceId: ctx.workspaceId,
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Task type not found'))
  }

  if (updateStatement) {
    if (data.isDefault === true) {
      const clearStmt = yield* commands.prepare(clearDefaultTaskTypesQuery, { workspaceId: ctx.workspaceId })
      yield* commands.batch([clearStmt, prepareDynamicD1Statement(ctx.db, updateStatement)])
    } else {
      yield* commands.runDynamic(updateStatement)
    }
  }

  yield* Effect.promise(async () => taskTypesCache.invalidate(ctx))
  return { ok: true }
}, Effect.uninterruptible)

export const deleteTaskType = Effect.fn('deleteTaskType')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* decodeEffectWith(decodeEntityId, id)
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }

  const commands = d1Commands(ctx.db)
  const inUse = yield* commands.run(findIssueByTypeIdQuery, {
    typeId: id,
    workspaceId: ctx.workspaceId,
  })
  if (inUse) {
    return yield* Effect.fail(new ConflictError('Task type is in use by one or more issues'))
  }

  const existing = yield* commands.run(findTaskTypeIdQuery, {
    id,
    workspaceId: ctx.workspaceId,
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Task type not found'))
  }

  yield* commands.run(deleteTaskTypeQuery, { id, workspaceId: ctx.workspaceId })

  yield* Effect.promise(async () => taskTypesCache.invalidate(ctx))
  return { ok: true }
}, Effect.uninterruptible)

export const buildDefaultTaskTypeStatements = Effect.fn('buildDefaultTaskTypeStatements')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<D1PreparedStatement[], unknown, SecureRandom.SecureRandom> {
  const defaults = [
    { key: 'epic', name: 'Epic', position: 1, isDefault: 0 },
    { key: 'story', name: 'Story', position: 2, isDefault: 0 },
    { key: 'task', name: 'Task', position: 3, isDefault: 1 },
    { key: 'bug', name: 'Bug', position: 4, isDefault: 0 },
  ]
  const commands = d1Commands(db)
  return yield* Effect.forEach(defaults, (taskType) =>
    Effect.flatMap(commandUuid, (id) =>
      commands.prepare(insertDefaultTaskTypeQuery, {
        id,
        isDefault: taskType.isDefault,
        key: taskType.key,
        name: taskType.name,
        position: taskType.position,
        workspaceId,
      }),
    ),
  )
})

export const seedDefaultTaskTypes = Effect.fn('seedDefaultTaskTypes')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const statements = yield* buildDefaultTaskTypeStatements(db, workspaceId)
  yield* d1Commands(db).batch(statements)
})
