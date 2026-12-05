import { and, eq, inArray, ne } from 'drizzle-orm'
import { Array, Predicate, Effect } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { z } from 'zod'

import { IdSchema } from '#contracts/inputs/common.ts'
import {
  CreateSprintSchema,
  ListSprintsSchema,
  MoveIssuesToSprintSchema,
  UpdateSprintSchema,
} from '#contracts/inputs/sprints.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import type { DataQueryError } from '#services/errors.ts'
import * as sprintQueries from '#services/sprints.ts'
import type { Sprint } from '#services/sprints.ts'

import { canWriteProject, effectiveProjectRole, hasProjectAccess, isWorkspaceAdmin } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { inChunks, selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'

/*
 * PROJ-311: sprints inherit their project's visibility. Reads on an ungranted
 * project 404/return empty; writes need a member/admin grant (owner/admin bypass).
 */
const requireSprintProjectWrite = async function requireSprintProjectWrite(
  ctx: ServiceCtx,
  projectId: string,
): Promise<void> {
  if (isWorkspaceAdmin(ctx.role)) {
    return
  }
  const role = await effectiveProjectRole(ctx, projectId)
  if (Predicate.isNullish(role)) {
    throw new NotFoundError('Sprint not found')
  }
  if (!canWriteProject(role)) {
    throw new ForbiddenError('Insufficient permissions')
  }
}

export const listSprints = Effect.fn('listSprints')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ items: Sprint[] }, DataQueryError | ValidationError> {
  const result = ListSprintsSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(z.flattenError(result.error)))
  }
  const { projectId } = result.data

  // A member without a grant on this project sees no sprints (existence hidden).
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
  const result = CreateSprintSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { projectId, name, goal, startDate, endDate } = result.data

  const orm = drizzle(ctx.db, { schema })
  const project = yield* Effect.promise(async () =>
    orm
      .select({ id: schema.projects.id })
      .from(schema.projects)
      .where(and(eq(schema.projects.id, projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
      .get(),
  )
  if (!project) {
    throw new NotFoundError('Project not found')
  }
  yield* Effect.promise(async () => requireSprintProjectWrite(ctx, projectId))

  const id = yield* commandUuid
  const now = currentEpochSeconds()

  yield* Effect.promise(async () =>
    orm.insert(schema.sprints).values(
      fieldsInOrder([
        ['id', id],
        ['workspaceId', ctx.workspaceId],
        ['projectId', projectId],
        ['name', name],
        ['goal', goal],
        ['status', 'planned'],
        ['startDate', startDate],
        ['endDate', endDate],
        ['createdAt', now],
        ['updatedAt', now],
      ]),
    ),
  )

  return { id }
}, Effect.uninterruptible)

type SprintUpdateData = z.infer<typeof UpdateSprintSchema>

type SprintSetData = Pick<Sprint, 'updatedAt'> &
  Partial<Pick<Sprint, 'name' | 'goal' | 'status' | 'startDate' | 'endDate'>>

const buildSprintSetData = function buildSprintSetData(data: SprintUpdateData, now: number): SprintSetData {
  const setData: SprintSetData = { updatedAt: now }

  if (Predicate.isNotNullish(data.name)) {
    setData.name = data.name
  }
  if ('goal' in data) {
    // oxlint-disable-next-line unicorn/no-null -- A supplied empty sprint field clears the stored column.
    setData.goal = data.goal ?? null
  }
  if (Predicate.isNotNullish(data.status)) {
    setData.status = data.status
  }
  if ('startDate' in data) {
    // oxlint-disable-next-line unicorn/no-null -- A supplied empty sprint field clears the stored column.
    setData.startDate = data.startDate ?? null
  }
  if ('endDate' in data) {
    // oxlint-disable-next-line unicorn/no-null -- A supplied empty sprint field clears the stored column.
    setData.endDate = data.endDate ?? null
  }

  return setData
}

const requireWritableSprintProject = async function requireWritableSprintProject(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  id: string,
): Promise<string> {
  const existing = await orm
    .select({ id: schema.sprints.id, projectId: schema.sprints.projectId })
    .from(schema.sprints)
    .where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))
    .get()
  if (!existing) {
    throw new NotFoundError('Sprint not found')
  }
  await requireSprintProjectWrite(ctx, existing.projectId)
  return existing.projectId
}

export const updateSprint = async function updateSprint(
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Promise<{ ok: boolean }> {
  const result = UpdateSprintSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { data } = result

  const orm = drizzle(ctx.db, { schema })
  await requireWritableSprintProject(ctx, orm, id)

  const now = currentEpochSeconds()
  const setData = buildSprintSetData(data, now)

  await orm
    .update(schema.sprints)
    .set(setData)
    .where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))

  return { ok: true }
}

export const completeSprint = async function completeSprint(ctx: ServiceCtx, id: string): Promise<{ ok: boolean }> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(z.flattenError(idCheck.error).formErrors, {}))
  }
  const orm = drizzle(ctx.db, { schema })
  const sprint = await orm
    .select({ status: schema.sprints.status, projectId: schema.sprints.projectId })
    .from(schema.sprints)
    .where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))
    .get()

  if (!sprint) {
    throw new NotFoundError('Sprint not found')
  }
  await requireSprintProjectWrite(ctx, sprint.projectId)
  if (sprint.status !== 'active') {
    throw new ValidationError(validationIssues(['Only active sprints can be completed'], {}))
  }

  const now = currentEpochSeconds()
  await orm
    .update(schema.sprints)
    .set({ status: 'completed', updatedAt: now })
    .where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))

  return { ok: true }
}

export const deleteSprint = async function deleteSprint(ctx: ServiceCtx, id: string): Promise<{ ok: boolean }> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(z.flattenError(idCheck.error).formErrors, {}))
  }
  const orm = drizzle(ctx.db, { schema })
  await requireWritableSprintProject(ctx, orm, id)

  /*
   * PROJ-863: unassign its issues explicitly — D1 doesn't guarantee FK enforcement
   * (see PROJ-407), so ON DELETE SET NULL alone can leave issues pointing at a
   * sprint that no longer exists.
   */
  await orm
    .update(schema.issues)
    // oxlint-disable-next-line unicorn/no-null -- Deleting the sprint must detach its issues.
    .set({ sprintId: null })
    .where(and(eq(schema.issues.sprintId, id), eq(schema.issues.workspaceId, ctx.workspaceId)))
  await orm
    .delete(schema.sprints)
    .where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)))

  return { ok: true }
}

export const moveIssuesToSprint = async function moveIssuesToSprint(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<{ ok: boolean; count: number }> {
  const result = MoveIssuesToSprintSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(z.flattenError(result.error))
  }
  const { issueIds, sprintId } = result.data

  const orm = drizzle(ctx.db, { schema })
  const projectId = await requireWritableSprintProject(ctx, orm, sprintId)

  /*
   * PROJ-357: requireSprintProjectWrite only checked the *sprint's* project.
   * Reject any caller-supplied issue that doesn't belong to that project —
   * otherwise a write grant on the sprint's project alone would let a caller
   * move issues from a project they have no access to (and sprints are
   * project-scoped, so cross-project membership would also be a data bug).
   */
  const foreignIssues = await selectInChunks(orm, issueIds, (chunk) =>
    orm
      .select({ id: schema.issues.id })
      .from(schema.issues)
      .where(
        and(
          inArray(schema.issues.id, chunk),
          eq(schema.issues.workspaceId, ctx.workspaceId),
          ne(schema.issues.projectId, projectId),
        ),
      ),
  )
  if (Array.isArrayNonEmpty(foreignIssues)) {
    throw new NotFoundError(`Issue not found: ${foreignIssues[0].id}`)
  }

  const now = currentEpochSeconds()
  /* Use inChunks because issueIds is a caller-supplied batch, so keep each UPDATE under D1's
   * 100-bound-parameter cap. See services/sql.ts. */
  await inChunks(issueIds, async (chunk) => {
    await orm
      .update(schema.issues)
      .set({ sprintId, updatedAt: now })
      .where(and(inArray(schema.issues.id, chunk), eq(schema.issues.workspaceId, ctx.workspaceId)))
    return []
  })

  /*
   * PROJ-871: no KV invalidation needed here. PROJ-863 narrowed the per-issue KV cache
   * (services/issues.ts's CachedIssueExtras) to only `rollup` and `customFields` —
   * sprint_id is read live from the issues row on every getIssue/listIssues call, never
   * served from that cache, so there is nothing to invalidate. This used to be
   * `Promise.all(issueIds.map(id => cache.invalidate(...)))`, one KV subrequest per issue
   * (up to 500, 10x the free-plan subrequest limit) invalidating a field the cache no
   * longer even stores.
   */
  return fieldsInOrder([
    ['ok', true],
    ['count', issueIds.length],
  ])
}
