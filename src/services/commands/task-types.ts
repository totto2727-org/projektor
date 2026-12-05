import { and, eq } from 'drizzle-orm'
import { Effect, Predicate } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { z } from 'zod'

import { IdSchema } from '#contracts/inputs/common.ts'
import { CreateTaskTypeSchema, UpdateTaskTypeSchema } from '#contracts/inputs/task-types.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SQLITE_FALSE, SQLITE_TRUE, drizzle, schema } from '#db'
import { listTaskTypes as queryTypes } from '#services/task-types.ts'

import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { prepareQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { createWorkspaceCatalogCache } from './workspace-catalog-cache.ts'

const INITIAL_TASK_POSITION = 0

const taskTypesCache = createWorkspaceCatalogCache('task-types', queryTypes)

const buildTaskTypeUpdateSet = function buildTaskTypeUpdateSet(
  data: z.infer<typeof UpdateTaskTypeSchema>,
): Record<string, unknown> {
  const setObj: Record<string, unknown> = {}
  if (Predicate.isNotNullish(data.name)) {
    setObj.name = data.name
  }
  if ('color' in data) {
    // oxlint-disable-next-line unicorn/no-null -- A supplied empty task type attribute clears its stored value.
    setObj.color = data.color ?? null
  }
  if ('icon' in data) {
    // oxlint-disable-next-line unicorn/no-null -- A supplied empty task type attribute clears its stored value.
    setObj.icon = data.icon ?? null
  }
  if (Predicate.isNotNullish(data.position)) {
    setObj.position = data.position
  }
  if (Predicate.isNotNullish(data.isDefault)) {
    setObj.isDefault = data.isDefault ? SQLITE_TRUE : SQLITE_FALSE
  }
  return setObj
}

export const listTaskTypes = async function listTaskTypes(ctx: ServiceCtx): Promise<unknown[]> {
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
    throw new ForbiddenError()
  }
  const result = CreateTaskTypeSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { key, name, color, icon, position, isDefault } = result.data

  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.promise(async () =>
    orm
      .select({ id: schema.taskTypes.id })
      .from(schema.taskTypes)
      .where(and(eq(schema.taskTypes.workspaceId, ctx.workspaceId), eq(schema.taskTypes.key, key)))
      .get(),
  )
  if (existing) {
    throw new ConflictError(`Task type key '${key}' already exists`)
  }

  if (isDefault === true) {
    yield* Effect.promise(async () =>
      orm.update(schema.taskTypes).set({ isDefault: 0 }).where(eq(schema.taskTypes.workspaceId, ctx.workspaceId)),
    )
  }

  const id = yield* commandUuid
  yield* Effect.promise(async () =>
    orm.insert(schema.taskTypes).values(
      fieldsInOrder([
        ['id', id],
        ['workspaceId', ctx.workspaceId],
        ['key', key],
        ['name', name],
        ['color', color],
        ['icon', icon],
        ['position', position ?? INITIAL_TASK_POSITION],
        ['isDefault', isDefault === true ? SQLITE_TRUE : SQLITE_FALSE],
      ]),
    ),
  )

  yield* Effect.promise(async () => taskTypesCache.invalidate(ctx))
  return { id, key, name }
}, Effect.uninterruptible)

export const updateTaskType = async function updateTaskType(
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Promise<{ ok: boolean }> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }
  const result = UpdateTaskTypeSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { data } = result
  const setObj = buildTaskTypeUpdateSet(data)

  const orm = drizzle(ctx.db, { schema })

  const existing = await orm
    .select({ id: schema.taskTypes.id })
    .from(schema.taskTypes)
    .where(and(eq(schema.taskTypes.id, id), eq(schema.taskTypes.workspaceId, ctx.workspaceId)))
    .get()
  if (!existing) {
    throw new NotFoundError('Task type not found')
  }

  const update = orm
    .update(schema.taskTypes)
    .set(setObj)
    .where(and(eq(schema.taskTypes.id, id), eq(schema.taskTypes.workspaceId, ctx.workspaceId)))
  const write =
    data.isDefault === true
      ? orm.batch([
          orm.update(schema.taskTypes).set({ isDefault: 0 }).where(eq(schema.taskTypes.workspaceId, ctx.workspaceId)),
          update,
        ])
      : update
  await write

  await taskTypesCache.invalidate(ctx)
  return { ok: true }
}

export const deleteTaskType = async function deleteTaskType(ctx: ServiceCtx, id: string): Promise<{ ok: boolean }> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(z.flattenError(idCheck.error).formErrors, {}))
  }
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }

  const orm = drizzle(ctx.db, { schema })
  const inUse = await orm
    .select({ id: schema.issues.id })
    .from(schema.issues)
    .where(and(eq(schema.issues.typeId, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
    .get()
  if (inUse) {
    throw new ConflictError('Task type is in use by one or more issues')
  }

  const existing = await orm
    .select({ id: schema.taskTypes.id })
    .from(schema.taskTypes)
    .where(and(eq(schema.taskTypes.id, id), eq(schema.taskTypes.workspaceId, ctx.workspaceId)))
    .get()
  if (!existing) {
    throw new NotFoundError('Task type not found')
  }

  await orm
    .delete(schema.taskTypes)
    .where(and(eq(schema.taskTypes.id, id), eq(schema.taskTypes.workspaceId, ctx.workspaceId)))

  await taskTypesCache.invalidate(ctx)
  return { ok: true }
}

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
  const orm = drizzle(db, { schema })
  return yield* Effect.forEach(defaults, (taskType) =>
    commandUuid.pipe(
      Effect.map((id) =>
        prepareQuery(
          db,
          orm
            .insert(schema.taskTypes)
            .values({
              id,
              workspaceId,
              key: taskType.key,
              name: taskType.name,
              position: taskType.position,
              isDefault: taskType.isDefault,
            })
            .onConflictDoNothing()
            .toSQL(),
        ),
      ),
    ),
  )
})

export const seedDefaultTaskTypes = Effect.fn('seedDefaultTaskTypes')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const statements = yield* buildDefaultTaskTypeStatements(db, workspaceId)
  yield* Effect.promise(async () => db.batch(statements))
})
