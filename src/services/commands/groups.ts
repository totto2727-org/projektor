import { Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import {
  AddGroupMemberSchema,
  CreateGroupSchema,
  SetGroupGrantSchema,
  UpdateGroupSchema,
} from '#contracts/inputs/groups.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { SQL_NULL, buildUpdateSet, d1Queries, runDynamicD1Run, sqlNullable } from '#db/reylo.ts'
import type { DataQueryError } from '#services/errors.ts'
import * as groupData from '#services/groups.ts'

import { isWorkspaceAdmin } from './access.ts'
import { insertActivity, recordActivity } from './activity.ts'
import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import deleteGroupMemberQuery from './sql/delete-group-member.sql'
import deleteGroupProjectGrantQuery from './sql/delete-group-project-grant.sql'
import findGroupIdByNameQuery from './sql/find-group-id-by-name.sql'
import findGroupMemberQuery from './sql/find-group-member.sql'
import findProjectInWorkspaceQuery from './sql/find-project-in-workspace.sql'
import findScopedGroupQuery from './sql/find-scoped-group.sql'
import findWorkspaceMemberIdQuery from './sql/find-workspace-member-id.sql'
import insertGroupMemberIgnoreQuery from './sql/insert-group-member-ignore.sql'
import insertGroupQuery from './sql/insert-group.sql'
import upsertGroupProjectGrantQuery from './sql/upsert-group-project-grant.sql'
import type { ServiceCtx } from './types.ts'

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

const findScopedGroup = (
  ctx: ServiceCtx,
  groupId: string,
): Effect.Effect<groupData.GroupRow | undefined, DataQueryError> =>
  d1Queries(ctx.db)
    .run('groups.findScoped', findScopedGroupQuery, { groupId, workspaceId: ctx.workspaceId })
    .pipe(Effect.map((row) => row ?? undefined))

const loadGroup = Effect.fn('loadGroup')(function* (
  ctx: ServiceCtx,
  groupId: string,
): Effect.fn.Return<groupData.GroupRow, DataQueryError | NotFoundError> {
  const group = yield* findScopedGroup(ctx, groupId)
  if (!group) {
    return yield* Effect.fail(new NotFoundError('Group not found'))
  }
  return group
})

const requireAdminGroup = Effect.fn('requireAdminGroup')(function* (
  ctx: ServiceCtx,
  groupId: string,
): Effect.fn.Return<groupData.GroupRow, DataQueryError | ForbiddenError | NotFoundError> {
  if (!isWorkspaceAdmin(ctx.role)) {
    return yield* Effect.fail(new ForbiddenError())
  }
  return yield* loadGroup(ctx, groupId)
})

export const listGroups = (ctx: ServiceCtx): ReturnType<typeof groupData.listGroups> =>
  groupData.listGroups(ctx.db, ctx.workspaceId, isWorkspaceAdmin(ctx.role) ? undefined : ctx.userId)

export const getGroup = Effect.fn('getGroup')(function* (
  ctx: ServiceCtx,
  groupId: string,
): Effect.fn.Return<GroupDetails, DataQueryError | ForbiddenError | NotFoundError> {
  const existing = yield* findScopedGroup(ctx, groupId)
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Group not found'))
  }

  if (!isWorkspaceAdmin(ctx.role)) {
    const own = yield* d1Queries(ctx.db).run('getGroup.checkMember', findGroupMemberQuery, {
      groupId,
      userId: ctx.userId,
    })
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

export const listMemberGroups = (
  ctx: ServiceCtx,
): Effect.Effect<Effect.Success<ReturnType<typeof groupData.listMemberGroups>>, DataQueryError | ForbiddenError> =>
  isWorkspaceAdmin(ctx.role) ? groupData.listMemberGroups(ctx.db, ctx.workspaceId) : Effect.fail(new ForbiddenError())

const decodeCreateGroup = Schema.decodeUnknownResult(CreateGroupSchema)
const decodeUpdateGroup = Schema.decodeUnknownResult(UpdateGroupSchema)
const decodeAddGroupMember = Schema.decodeUnknownResult(AddGroupMemberSchema)
const decodeSetGroupGrant = Schema.decodeUnknownResult(SetGroupGrantSchema)

export const createGroup = Effect.fn('createGroup')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<CreatedGroup, unknown, SecureRandom.SecureRandom> {
  requireAdmin(ctx)
  const { name, description } = yield* decodeEffectWith(decodeCreateGroup, input)

  const queries = d1Queries(ctx.db)
  const existing = yield* queries.run('createGroup.checkName', findGroupIdByNameQuery, {
    name,
    workspaceId: ctx.workspaceId,
  })
  if (existing) {
    return yield* Effect.fail(new ConflictError(`Group "${name}" already exists`))
  }

  const id = yield* commandUuid
  const now = currentEpochSeconds()
  yield* queries.run('createGroup.insert', insertGroupQuery, {
    createdAt: now,
    description: sqlNullable(description),
    id,
    name,
    workspaceId: ctx.workspaceId,
  })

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
  const parsed = yield* decodeEffectWith(decodeUpdateGroup, input)
  const { name, description, clear } = parsed

  yield* loadGroup(ctx, groupId)

  if (Predicate.isNotNullish(name)) {
    const clash = yield* d1Queries(ctx.db).run('updateGroup.checkName', findGroupIdByNameQuery, {
      name,
      workspaceId: ctx.workspaceId,
    })
    if (clash && clash.id !== groupId) {
      return yield* Effect.fail(new ConflictError(`Group "${name}" already exists`))
    }
  }

  const setClause = buildUpdateSet([
    ['name', name],
    ['description', Predicate.isNotNullish(clear) ? SQL_NULL : description],
  ])
  if (setClause) {
    yield* runDynamicD1Run(ctx.db, 'updateGroup.update', {
      params: [...setClause.params, groupId, ctx.workspaceId],
      sql: `UPDATE user_groups SET ${setClause.sql} WHERE id = ? AND workspace_id = ?`,
    })
  }

  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      action: 'updated',
      diff: parsed,
      entityId: groupId,
      entityType: 'group',
    }),
  )
  return { ok: true }
}, Effect.uninterruptible)

export const deleteGroup = Effect.fn('deleteGroup')(function* (
  ctx: ServiceCtx,
  groupId: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* requireAdminGroup(ctx, groupId)

  /*
   * PROJ-923: D1 doesn't guarantee the FK cascades (PROJ-407) — remove the group's
   * members and project grants explicitly, in the same batch as the group itself.
   */
  yield* d1Queries(ctx.db).batch('deleteGroup.batch', [
    ctx.db.prepare('DELETE FROM user_group_members WHERE group_id = ?').bind(groupId),
    ctx.db.prepare('DELETE FROM group_project_grants WHERE group_id = ?').bind(groupId),
    ctx.db.prepare('DELETE FROM user_groups WHERE id = ? AND workspace_id = ?').bind(groupId, ctx.workspaceId),
  ])

  yield* Effect.promise(async () => recordActivity(ctx, { action: 'deleted', entityId: groupId, entityType: 'group' }))
  return { ok: true }
}, Effect.uninterruptible)

export const addGroupMember = Effect.fn('addGroupMember')(function* (
  ctx: ServiceCtx,
  groupId: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  requireAdmin(ctx)
  const { userId } = yield* decodeEffectWith(decodeAddGroupMember, input)

  yield* loadGroup(ctx, groupId)

  const queries = d1Queries(ctx.db)
  const wsMember = yield* queries.run('addGroupMember.checkWorkspaceMember', findWorkspaceMemberIdQuery, {
    userId,
    workspaceId: ctx.workspaceId,
  })
  if (!wsMember) {
    return yield* Effect.fail(new ValidationError(validationIssues(['User is not a workspace member'])))
  }

  yield* queries.run('addGroupMember.insert', insertGroupMemberIgnoreQuery, {
    addedAt: currentEpochSeconds(),
    addedBy: ctx.userId,
    groupId,
    userId,
  })

  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      action: 'updated',
      diff: { addedMember: userId },
      entityId: groupId,
      entityType: 'group',
    }),
  )
  return { ok: true }
}, Effect.uninterruptible)

export const removeGroupMember = Effect.fn('removeGroupMember')(function* (
  ctx: ServiceCtx,
  groupId: string,
  userId: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* requireAdminGroup(ctx, groupId)

  yield* d1Queries(ctx.db).run('removeGroupMember.delete', deleteGroupMemberQuery, { groupId, userId })

  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      action: 'updated',
      diff: { removedMember: userId },
      entityId: groupId,
      entityType: 'group',
    }),
  )
  return { ok: true }
}, Effect.uninterruptible)

export const setGroupGrant = Effect.fn('setGroupGrant')(function* (
  ctx: ServiceCtx,
  groupId: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  requireAdmin(ctx)
  const { projectId, role } = yield* decodeEffectWith(decodeSetGroupGrant, input)

  yield* loadGroup(ctx, groupId)

  const queries = d1Queries(ctx.db)
  const project = yield* queries.run('setGroupGrant.findProject', findProjectInWorkspaceQuery, {
    projectId,
    workspaceId: ctx.workspaceId,
  })
  if (!project) {
    return yield* Effect.fail(new NotFoundError('Project not found'))
  }

  yield* queries.run('setGroupGrant.upsert', upsertGroupProjectGrantQuery, { groupId, projectId, role })

  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      action: 'updated',
      diff: { grant: { projectId, role } },
      entityId: groupId,
      entityType: 'group',
    }),
  )
  return { ok: true }
}, Effect.uninterruptible)

export const removeGroupGrant = Effect.fn('removeGroupGrant')(function* (
  ctx: ServiceCtx,
  groupId: string,
  projectId: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* requireAdminGroup(ctx, groupId)

  yield* d1Queries(ctx.db).run('removeGroupGrant.delete', deleteGroupProjectGrantQuery, { groupId, projectId })

  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      action: 'updated',
      diff: { removedGrant: projectId },
      entityId: groupId,
      entityType: 'group',
    }),
  )
  return { ok: true }
}, Effect.uninterruptible)
