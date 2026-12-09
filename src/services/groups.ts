import { Effect, Iterable, Predicate } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { decodeProjectRole } from '#db/decoders.ts'
import type { ProjectRole } from '#db/decoders.ts'
import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import findGroupSql from './sql/find-group.sql'
import listGroupGrantsSql from './sql/list-group-grants.sql'
import listGroupMembersSql from './sql/list-group-members.sql'
import listGroupsAllSql from './sql/list-groups-all.sql'
import listGroupsByMemberSql from './sql/list-groups-by-member.sql'
import listMemberGroupsSql from './sql/list-member-groups.sql'

export interface GroupRow {
  id: string
  workspaceId: string
  name: string
  description: string | null
  createdAt: number
}

export type Group = Omit<GroupRow, 'description'> & { description?: string }

interface GroupListRow {
  id: string
  name: string
  description?: string
  createdAt: number
  grantCount: number
  memberCount: number
}

interface GroupMember {
  userId: string
  email: string
  name: string
  addedAt: number
  addedBy: string | null
}

interface GroupGrant {
  projectId: string
  projectName: string
  projectKey: string
  role: ProjectRole
}

interface MemberGroups {
  groups: { id: string; name: string }[]
  userId: string
}

/**
 * The app decides whether to pass a membership filter or request all workspace groups.
 *
 * @param {D1Database} db Database that stores groups and memberships.
 * @param {string} workspaceId Workspace that owns the groups.
 * @param {string} [memberUserId] Restrict the result to groups that include this user.
 * @returns {Effect.Effect<GroupListRow[], DataQueryError>} Matching groups with membership and grant counts.
 */
export const listGroups = function listGroups(
  db: D1Database,
  workspaceId: string,
  memberUserId?: string,
): Effect.Effect<GroupListRow[], DataQueryError> {
  const query = Predicate.isNotNullish(memberUserId)
    ? d1Queries(db).run('listGroups', listGroupsByMemberSql, { memberUserId, workspaceId })
    : d1Queries(db).run('listGroups', listGroupsAllSql, { workspaceId })

  return query.pipe(
    Effect.map((rows) =>
      rows.map((row) => {
        const group: GroupListRow = {
          createdAt: row.createdAt,
          grantCount: row.grantCount,
          id: row.id ?? '',
          memberCount: row.memberCount,
          name: row.name,
        }
        if (Predicate.isNotNullish(row.description)) {
          group.description = row.description
        }
        return group
      }),
    ),
  )
}

export const findGroup = function findGroup(
  db: D1Database,
  workspaceId: string,
  groupId: string,
): Effect.Effect<Group | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findGroup', findGroupSql, { groupId, workspaceId })
    .pipe(
      Effect.map((row): Group | undefined => {
        if (!row) {
          return undefined
        }
        const group: Group = {
          createdAt: row.createdAt,
          id: row.id,
          name: row.name,
          workspaceId: row.workspaceId,
        }
        if (Predicate.isNotNullish(row.description)) {
          group.description = row.description
        }
        return group
      }),
    )
}

export const listGroupMembers = function listGroupMembers(
  db: D1Database,
  workspaceId: string,
  groupId: string,
): Effect.Effect<GroupMember[], DataQueryError> {
  return d1Queries(db).run('listGroupMembers', listGroupMembersSql, { groupId, workspaceId })
}

export const listGroupGrants = function listGroupGrants(
  db: D1Database,
  workspaceId: string,
  groupId: string,
): Effect.Effect<GroupGrant[], DataQueryError> {
  return d1Queries(db)
    .run('listGroupGrants', listGroupGrantsSql, { groupId, workspaceId })
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          decodeProjectRole('listGroupGrants', row.role).pipe(
            Effect.map((role) => ({
              projectId: row.projectId,
              projectKey: row.projectKey,
              projectName: row.projectName,
              role,
            })),
          ),
        ),
      ),
    )
}

export const listMemberGroups = function listMemberGroups(
  db: D1Database,
  workspaceId: string,
): Effect.Effect<MemberGroups[], DataQueryError> {
  return d1Queries(db)
    .run('listMemberGroups', listMemberGroupsSql, { workspaceId })
    .pipe(
      Effect.map((rows) => {
        const byUser = new Map<string, { id: string; name: string }[]>()
        Iterable.forEach(rows, (row) => {
          if (!byUser.has(row.userId)) {
            byUser.set(row.userId, [])
          }
          if (isNonEmptyText(row.groupId) && isNonEmptyText(row.groupName)) {
            byUser.get(row.userId)?.push({ id: row.groupId, name: row.groupName })
          }
        })
        return Array.from(byUser, ([userId, groups]) => ({ groups, userId }))
      }),
    )
}
