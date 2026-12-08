import { and, eq, sql } from 'drizzle-orm'
import { Effect, Predicate, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import {
  AddGroupMemberSchema,
  CreateGroupSchema,
  SetGroupGrantSchema,
  UpdateGroupSchema,
} from '#contracts/inputs/groups.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import type { DataQueryError } from '#services/errors.ts'
import * as groupData from '#services/groups.ts'

import { isWorkspaceAdmin } from './access.ts'
import { insertActivity, recordActivity } from './activity.ts'
import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import type { ServiceCtx } from './types.ts'

type GroupOrm = ReturnType<typeof drizzle<typeof schema>>
type GroupDetails = groupData.Group & {
  grants: Effect.Success<ReturnType<typeof groupData.listGroupGrants>>
  members: Effect.Success<ReturnType<typeof groupData.listGroupMembers>>
}
interface CreatedGroup {
  id: string
  name: string
  description?: string
}

const requireAdmin = function requireAdmin(ctx: ServiceCtx): void {
  if (!isWorkspaceAdmin(ctx.role)) {
    throw new ForbiddenError()
  }
}

const findScopedGroup = async function findScopedGroup(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  groupId: string,
): Promise<groupData.GroupRow | undefined> {
  return orm
    .select()
    .from(schema.userGroups)
    .where(and(eq(schema.userGroups.id, groupId), eq(schema.userGroups.workspaceId, ctx.workspaceId)))
    .get()
}

const loadGroup = async function loadGroup(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  groupId: string,
): Promise<groupData.GroupRow> {
  const group = await findScopedGroup(orm, ctx, groupId)
  if (!group) {
    throw new NotFoundError('Group not found')
  }
  return group
}

/**
 * Requires workspace-admin, then loads the group (or throws NotFound).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} groupId The group ID in the caller's workspace.
 * @returns {Promise<{ orm: GroupOrm; group: groupData.GroupRow }>} The database connection and group after the admin check.
 */
const requireAdminGroup = async function requireAdminGroup(
  ctx: ServiceCtx,
  groupId: string,
): Promise<{ orm: GroupOrm; group: groupData.GroupRow }> {
  requireAdmin(ctx)
  const orm = drizzle(ctx.db, { schema })
  const group = await loadGroup(orm, ctx, groupId)
  return fieldsInOrder([
    ['orm', orm],
    ['group', group],
  ])
}

/**
 * List groups. Owner/admin see every group in the workspace; a plain member sees
 * only the groups they belong to (ticket: "members see only their own groups").
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @returns {ReturnType<typeof groupData.listGroups>} The groups visible to the caller and their membership and grant counts.
 */
export const listGroups = (ctx: ServiceCtx): ReturnType<typeof groupData.listGroups> =>
  groupData.listGroups(ctx.db, ctx.workspaceId, isWorkspaceAdmin(ctx.role) ? undefined : ctx.userId)

/**
 * Full group detail: members and project grants. Owner/admin may view any group;
 * a plain member may view only groups they belong to.
 */
export const getGroup = Effect.fn('getGroup')(function* (
  ctx: ServiceCtx,
  groupId: string,
): Effect.fn.Return<GroupDetails, DataQueryError | ForbiddenError | NotFoundError> {
  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.promise(async () => findScopedGroup(orm, ctx, groupId))
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Group not found'))
  }

  if (!isWorkspaceAdmin(ctx.role)) {
    const own = yield* Effect.promise(async () =>
      orm
        .select({ userId: schema.userGroupMembers.userId })
        .from(schema.userGroupMembers)
        .where(and(eq(schema.userGroupMembers.groupId, groupId), eq(schema.userGroupMembers.userId, ctx.userId)))
        .get(),
    )
    if (!own) {
      return yield* Effect.fail(new ForbiddenError())
    }
  }

  const group = yield* groupData.findGroup(ctx.db, ctx.workspaceId, groupId)
  if (!group) {
    return yield* Effect.fail(new NotFoundError('Group not found'))
  }
  const members = yield* groupData.listGroupMembers(ctx.db, ctx.workspaceId, groupId)
  const grants = yield* groupData.listGroupGrants(ctx.db, ctx.workspaceId, groupId)

  return {
    ...group,
    ...fieldsInOrder([
      ['members', members],
      ['grants', grants],
    ]),
  }
})

/**
 * Per-member group membership for the whole workspace (owner/admin only).
 * Includes members with zero groups so the pending state is visible.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @returns {Effect.Effect} The authorized workspace member and group lists, or a forbidden or query failure.
 */
export const listMemberGroups = (
  ctx: ServiceCtx,
): Effect.Effect<Effect.Success<ReturnType<typeof groupData.listMemberGroups>>, DataQueryError | ForbiddenError> =>
  isWorkspaceAdmin(ctx.role) ? groupData.listMemberGroups(ctx.db, ctx.workspaceId) : Effect.fail(new ForbiddenError())

export const createGroup = Effect.fn('createGroup')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<CreatedGroup, unknown, SecureRandom.SecureRandom> {
  requireAdmin(ctx)
  const parsed = CreateGroupSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { name, description } = parsed.data

  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.promise(async () =>
    orm
      .select({ id: schema.userGroups.id })
      .from(schema.userGroups)
      .where(and(eq(schema.userGroups.workspaceId, ctx.workspaceId), eq(schema.userGroups.name, name)))
      .get(),
  )
  if (existing) {
    throw new ConflictError(`Group "${name}" already exists`)
  }

  const id = yield* commandUuid
  const now = currentEpochSeconds()
  yield* Effect.promise(async () =>
    orm.insert(schema.userGroups).values(
      fieldsInOrder([
        ['id', id],
        ['workspaceId', ctx.workspaceId],
        ['name', name],
        ['description', description],
        ['createdAt', now],
      ]),
    ),
  )

  yield* insertActivity(ctx, {
    action: 'created',
    diff: { name },
    entityId: id,
    entityType: 'group',
  })
  return { id, name, ...(Predicate.isNullish(description) ? undefined : { description }) }
}, Effect.uninterruptible)

export const updateGroup = Effect.fn('updateGroup')(function* (
  ctx: ServiceCtx,
  groupId: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  requireAdmin(ctx)
  const parsed = UpdateGroupSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }

  const { name, description, clear } = parsed.data

  const orm = drizzle(ctx.db, { schema })
  yield* Effect.tryPromise({ catch: identity, try: async () => loadGroup(orm, ctx, groupId) })

  if (Predicate.isNotNullish(name)) {
    const clash = yield* Effect.tryPromise({
      catch: identity,
      try: async () =>
        orm
          .select({ id: schema.userGroups.id })
          .from(schema.userGroups)
          .where(and(eq(schema.userGroups.workspaceId, ctx.workspaceId), eq(schema.userGroups.name, name)))
          .get(),
    })
    if (clash && clash.id !== groupId) {
      return yield* Effect.fail(new ConflictError(`Group "${name}" already exists`))
    }
  }

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .update(schema.userGroups)
        .set({ name, description: clear ? sql`NULL` : description })
        .where(and(eq(schema.userGroups.id, groupId), eq(schema.userGroups.workspaceId, ctx.workspaceId))),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      recordActivity(ctx, {
        action: 'updated',
        diff: parsed.data,
        entityId: groupId,
        entityType: 'group',
      }),
  })
  return { ok: true }
}, Effect.uninterruptible)

export const deleteGroup = Effect.fn('deleteGroup')(function* (
  ctx: ServiceCtx,
  groupId: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* Effect.tryPromise({ catch: identity, try: async () => requireAdminGroup(ctx, groupId) })

  /*
   * PROJ-923: D1 doesn't guarantee the FK cascades (PROJ-407) — remove the group's
   * members and project grants explicitly, in the same batch as the group itself.
   */
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      ctx.db.batch([
        ctx.db.prepare('DELETE FROM user_group_members WHERE group_id = ?').bind(groupId),
        ctx.db.prepare('DELETE FROM group_project_grants WHERE group_id = ?').bind(groupId),
        ctx.db.prepare('DELETE FROM user_groups WHERE id = ? AND workspace_id = ?').bind(groupId, ctx.workspaceId),
      ]),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () => recordActivity(ctx, { action: 'deleted', entityId: groupId, entityType: 'group' }),
  })
  return { ok: true }
}, Effect.uninterruptible)

export const addGroupMember = Effect.fn('addGroupMember')(function* (
  ctx: ServiceCtx,
  groupId: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  requireAdmin(ctx)
  const parsed = AddGroupMemberSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { userId } = parsed.data

  const orm = drizzle(ctx.db, { schema })
  yield* Effect.tryPromise({ catch: identity, try: async () => loadGroup(orm, ctx, groupId) })

  // The target must already be a member of this workspace.
  const wsMember = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({ userId: schema.workspaceMembers.userId })
        .from(schema.workspaceMembers)
        .where(
          and(eq(schema.workspaceMembers.workspaceId, ctx.workspaceId), eq(schema.workspaceMembers.userId, userId)),
        )
        .get(),
  })
  if (!wsMember) {
    return yield* Effect.fail(new ValidationError(validationIssues(['User is not a workspace member'])))
  }

  const now = currentEpochSeconds()
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .insert(schema.userGroupMembers)
        .values(
          fieldsInOrder([
            ['groupId', groupId],
            ['userId', userId],
            ['addedBy', ctx.userId],
            ['addedAt', now],
          ]),
        )
        .onConflictDoNothing(),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      recordActivity(ctx, {
        action: 'updated',
        diff: { addedMember: userId },
        entityId: groupId,
        entityType: 'group',
      }),
  })
  return { ok: true }
}, Effect.uninterruptible)

export const removeGroupMember = Effect.fn('removeGroupMember')(function* (
  ctx: ServiceCtx,
  groupId: string,
  userId: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  const { orm } = yield* Effect.tryPromise({ catch: identity, try: async () => requireAdminGroup(ctx, groupId) })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .delete(schema.userGroupMembers)
        .where(and(eq(schema.userGroupMembers.groupId, groupId), eq(schema.userGroupMembers.userId, userId))),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      recordActivity(ctx, {
        action: 'updated',
        diff: { removedMember: userId },
        entityId: groupId,
        entityType: 'group',
      }),
  })
  return { ok: true }
}, Effect.uninterruptible)

export const setGroupGrant = Effect.fn('setGroupGrant')(function* (
  ctx: ServiceCtx,
  groupId: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  requireAdmin(ctx)
  const parsed = SetGroupGrantSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId, role } = parsed.data

  const orm = drizzle(ctx.db, { schema })
  yield* Effect.tryPromise({ catch: identity, try: async () => loadGroup(orm, ctx, groupId) })

  // The project must belong to this workspace.
  const project = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(and(eq(schema.projects.id, projectId), eq(schema.projects.workspaceId, ctx.workspaceId)))
        .get(),
  })
  if (!project) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .insert(schema.groupProjectGrants)
        .values({ groupId, projectId, role })
        .onConflictDoUpdate({
          target: [schema.groupProjectGrants.groupId, schema.groupProjectGrants.projectId],
          set: { role },
        }),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      recordActivity(ctx, {
        action: 'updated',
        diff: { grant: { projectId, role } },
        entityId: groupId,
        entityType: 'group',
      }),
  })
  return { ok: true }
}, Effect.uninterruptible)

export const removeGroupGrant = Effect.fn('removeGroupGrant')(function* (
  ctx: ServiceCtx,
  groupId: string,
  projectId: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  requireAdmin(ctx)
  const orm = drizzle(ctx.db, { schema })
  yield* Effect.tryPromise({ catch: identity, try: async () => loadGroup(orm, ctx, groupId) })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .delete(schema.groupProjectGrants)
        .where(and(eq(schema.groupProjectGrants.groupId, groupId), eq(schema.groupProjectGrants.projectId, projectId))),
  })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      recordActivity(ctx, {
        action: 'updated',
        diff: { removedGrant: projectId },
        entityId: groupId,
        entityType: 'group',
      }),
  })
  return { ok: true }
}, Effect.uninterruptible)
