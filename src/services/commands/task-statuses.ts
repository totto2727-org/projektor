import { and, eq, sql } from 'drizzle-orm'
import type { SQLiteUpdateSetSource } from 'drizzle-orm/sqlite-core'
import { Effect, Predicate, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { z } from 'zod'

import { IdSchema } from '#contracts/inputs/common.ts'
import { CreateTaskStatusSchema, UpdateTaskStatusSchema } from '#contracts/inputs/task-statuses.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SQLITE_FALSE, SQLITE_TRUE, drizzle, schema } from '#db'
import { listTaskStatuses as queryStatuses } from '#services/task-statuses.ts'
import type { TaskStatusRow } from '#services/task-statuses.ts'

import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { buildCloseIssueReviewTargetsStatement } from './review-targets.ts'
import { prepareQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { createWorkspaceCatalogCache } from './workspace-catalog-cache.ts'

const INITIAL_TASK_POSITION = 0

const taskStatusesCache = createWorkspaceCatalogCache('task-statuses:v2', queryStatuses)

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
    throw new ForbiddenError()
  }
  const result = CreateTaskStatusSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { key, name, category, color, position, isDefault, isReviewStep } = result.data

  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.promise(async () =>
    orm
      .select({ id: schema.taskStatuses.id })
      .from(schema.taskStatuses)
      .where(and(eq(schema.taskStatuses.workspaceId, ctx.workspaceId), eq(schema.taskStatuses.key, key)))
      .get(),
  )
  if (existing) {
    throw new ConflictError(`Task status key '${key}' already exists`)
  }

  if (isDefault === true) {
    yield* Effect.promise(async () =>
      orm.update(schema.taskStatuses).set({ isDefault: 0 }).where(eq(schema.taskStatuses.workspaceId, ctx.workspaceId)),
    )
  }

  const id = yield* commandUuid
  yield* Effect.promise(async () =>
    orm.insert(schema.taskStatuses).values(
      fieldsInOrder([
        ['id', id],
        ['workspaceId', ctx.workspaceId],
        ['key', key],
        ['name', name],
        ['category', category],
        ['color', color],
        ['position', position ?? INITIAL_TASK_POSITION],
        ['isDefault', isDefault === true ? SQLITE_TRUE : SQLITE_FALSE],
        ['isReviewStep', isReviewStep === true ? SQLITE_TRUE : SQLITE_FALSE],
      ]),
    ),
  )

  yield* Effect.promise(async () => taskStatusesCache.invalidate(ctx))
  return { id, key, name }
}, Effect.uninterruptible)

type TaskStatusUpdateData = z.infer<typeof UpdateTaskStatusSchema>

const buildTaskStatusSetObj = function buildTaskStatusSetObj({
  clear,
  isDefault,
  isReviewStep,
  ...values
}: TaskStatusUpdateData): SQLiteUpdateSetSource<typeof schema.taskStatuses> {
  return {
    ...values,
    color: clear ? sql`NULL` : values.color,
    isDefault: Predicate.isNotNullish(isDefault) ? Number(isDefault) : undefined,
    isReviewStep: Predicate.isNotNullish(isReviewStep) ? Number(isReviewStep) : undefined,
  }
}

const requireTaskStatusCategory = Effect.fn('requireTaskStatusCategory')(function* (
  orm: ReturnType<typeof drizzle<typeof schema>>,
  workspaceId: string,
  id: string,
): Effect.fn.Return<typeof schema.taskStatuses.$inferSelect.category, unknown> {
  const existing = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({ category: schema.taskStatuses.category })
        .from(schema.taskStatuses)
        .where(and(eq(schema.taskStatuses.id, id), eq(schema.taskStatuses.workspaceId, workspaceId)))
        .get(),
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Task status not found'))
  }
  return existing.category
})

export const updateTaskStatus = Effect.fn('updateTaskStatus')(function* (
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const result = UpdateTaskStatusSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(z.flattenError(result.error)))
  }
  const { data } = result

  const setObj = buildTaskStatusSetObj(data)
  const orm = drizzle(ctx.db, { schema })

  const existingCategory = yield* requireTaskStatusCategory(orm, ctx.workspaceId, id)

  /*
   * PROJ-849: a status's category can change after issues already reference it by
   * status_id — re-sync issues.status_category for every issue on this status in the
   * same batch as the status update, so the two never drift (open/backlog tile counts
   * and anything else reading status_category depend on it staying in sync).
   */
  const categoryChanged = Predicate.isNotNullish(data.category) && data.category !== existingCategory

  const statusUpdate = orm
    .update(schema.taskStatuses)
    .set(setObj)
    .where(and(eq(schema.taskStatuses.id, id), eq(schema.taskStatuses.workspaceId, ctx.workspaceId)))

  const clearDefaults = orm
    .update(schema.taskStatuses)
    .set({ isDefault: 0 })
    .where(eq(schema.taskStatuses.workspaceId, ctx.workspaceId))
  if (categoryChanged) {
    const issuesResync = orm
      .update(schema.issues)
      .set({ statusCategory: data.category })
      .where(and(eq(schema.issues.statusId, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
    yield* Effect.tryPromise({
      catch: identity,
      try: async () =>
        ctx.db.batch([
          ...(data.isDefault === true ? [prepareQuery(ctx.db, clearDefaults.toSQL())] : []),
          prepareQuery(ctx.db, statusUpdate.toSQL()),
          prepareQuery(ctx.db, issuesResync.toSQL()),
          buildCloseIssueReviewTargetsStatement(ctx, { statusId: id }),
        ]),
    })
  } else if (data.isDefault === true) {
    yield* Effect.tryPromise({ catch: identity, try: async () => orm.batch([clearDefaults, statusUpdate]) })
  } else {
    yield* Effect.tryPromise({ catch: identity, try: async () => statusUpdate })
  }

  yield* Effect.tryPromise({ catch: identity, try: async () => taskStatusesCache.invalidate(ctx) })
  return { ok: true }
}, Effect.uninterruptible)

export const deleteTaskStatus = Effect.fn('deleteTaskStatus')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    const { formErrors } = z.flattenError(idCheck.error)
    return yield* Effect.fail(new ValidationError(validationIssues(formErrors)))
  }
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }

  const orm = drizzle(ctx.db, { schema })
  const row = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({ isDefault: schema.taskStatuses.isDefault })
        .from(schema.taskStatuses)
        .where(and(eq(schema.taskStatuses.id, id), eq(schema.taskStatuses.workspaceId, ctx.workspaceId)))
        .get(),
  })
  if (!row) {
    return yield* Effect.fail(new NotFoundError('Task status not found'))
  }
  if (row.isDefault === SQLITE_TRUE) {
    return yield* Effect.fail(new ConflictError('Cannot delete the default task status'))
  }

  const inUse = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({ id: schema.issues.id })
        .from(schema.issues)
        .where(and(eq(schema.issues.statusId, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
        .get(),
  })
  if (inUse) {
    return yield* Effect.fail(new ConflictError('Task status is in use by one or more issues'))
  }

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .delete(schema.taskStatuses)
        .where(and(eq(schema.taskStatuses.id, id), eq(schema.taskStatuses.workspaceId, ctx.workspaceId))),
  })

  yield* Effect.tryPromise({ catch: identity, try: async () => taskStatusesCache.invalidate(ctx) })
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
  const orm = drizzle(db, { schema })
  return yield* Effect.forEach(defaults, (selectedStatus) =>
    commandUuid.pipe(
      Effect.map((id) =>
        prepareQuery(
          db,
          orm
            .insert(schema.taskStatuses)
            .values({
              id,
              workspaceId,
              key: selectedStatus.key,
              name: selectedStatus.name,
              category: selectedStatus.category,
              position: selectedStatus.position,
              isDefault: selectedStatus.isDefault,
              isReviewStep: selectedStatus.isReviewStep,
            })
            .onConflictDoNothing()
            .toSQL(),
        ),
      ),
    ),
  )
})

export const seedDefaultTaskStatuses = Effect.fn('seedDefaultTaskStatuses')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const statements = yield* buildDefaultTaskStatusStatements(db, workspaceId)
  yield* Effect.promise(async () => db.batch(statements))
})

interface ResolvedStatus {
  id?: string
  key: string
  category?: string
  isReviewStep: boolean
}

// No task_statuses row backs the key: only the built-in "in_review" is a review step.
const statusFromLegacyKey = (key: string): ResolvedStatus => ({ key, isReviewStep: key === 'in_review' })

/*
 * PROJ-870: also returns the resolved status's category, read from the same row lookup —
 * the issue write paths previously re-queried task_statuses by id just to get it.
 * category is undefined when no task_statuses row backs the result (legacy key / fallback).
 * PROJ-749: isReviewStep is the status's explicit review-step flag (only the built-in
 * "in_review" key counts when there is no backing row).
 */
export const resolveStatus = async function resolveStatus(
  ctx: ServiceCtx,
  { statusId, legacyStatus, legacyOnly }: { statusId?: string; legacyStatus?: string; legacyOnly?: boolean },
): Promise<ResolvedStatus> {
  if (legacyOnly === true) {
    return statusFromLegacyKey(isNonEmptyText(legacyStatus) ? legacyStatus : 'backlog')
  }

  const orm = drizzle(ctx.db, { schema })
  const cols = {
    id: schema.taskStatuses.id,
    key: schema.taskStatuses.key,
    category: schema.taskStatuses.category,
    isReviewStep: schema.taskStatuses.isReviewStep,
  }
  type Row = Pick<typeof schema.taskStatuses.$inferSelect, keyof typeof cols>
  const fromRow = (row: Row): ResolvedStatus => ({
    ...row,
    isReviewStep: row.isReviewStep === SQLITE_TRUE,
  })
  if (isNonEmptyText(statusId)) {
    const found = await orm
      .select(cols)
      .from(schema.taskStatuses)
      .where(and(eq(schema.taskStatuses.id, statusId), eq(schema.taskStatuses.workspaceId, ctx.workspaceId)))
      .get()
    if (!found) {
      throw new ValidationError(validationIssues(['Task status not found in this workspace']))
    }
    return fromRow(found)
  }
  if (isNonEmptyText(legacyStatus)) {
    const found = await orm
      .select(cols)
      .from(schema.taskStatuses)
      .where(and(eq(schema.taskStatuses.workspaceId, ctx.workspaceId), eq(schema.taskStatuses.key, legacyStatus)))
      .get()
    return found ? fromRow(found) : statusFromLegacyKey(legacyStatus)
  }
  const def = await orm
    .select(cols)
    .from(schema.taskStatuses)
    .where(and(eq(schema.taskStatuses.workspaceId, ctx.workspaceId), eq(schema.taskStatuses.isDefault, SQLITE_TRUE)))
    .get()
  return def ? fromRow(def) : statusFromLegacyKey('backlog')
}
