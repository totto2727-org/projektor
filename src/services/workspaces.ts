import { Effect, Predicate } from 'effect'

import type { WorkspaceBrand } from '#db'
import { decodeStringArrayJson, decodeWorkspaceBrand, decodeWorkspaceRole } from '#db/decoders.ts'
import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import findWorkspaceBySlugSql from './sql/find-workspace-by-slug.sql'
import findWorkspaceMembershipSql from './sql/find-workspace-membership.sql'
import listWorkspaceMembersSql from './sql/list-workspace-members.sql'
import listWorkspaceTokenMetadataSql from './sql/list-workspace-token-metadata.sql'
import listWorkspacesSql from './sql/list-workspaces.sql'
import readWorkspaceBrandSql from './sql/read-workspace-brand.sql'
import type {
  Workspace,
  WorkspaceMember,
  WorkspaceMemberRelation,
  WorkspaceMembership,
  WorkspaceTokenMetadata,
} from './types.ts'

export type {
  Workspace,
  WorkspaceMember,
  WorkspaceMemberRelation,
  WorkspaceMembership,
  WorkspaceTokenMetadata,
} from './types.ts'
export type { WorkspaceBrand } from '#db'

export const listWorkspaces = function listWorkspaces(
  db: D1Database,
  userId: string,
): Effect.Effect<WorkspaceMembership[], DataQueryError> {
  return d1Queries(db)
    .run('listWorkspaces', listWorkspacesSql, { userId })
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, ({ role, ...row }) =>
          decodeWorkspaceRole('listWorkspaces', role).pipe(
            Effect.map((decodedRole) => ({ ...row, role: decodedRole })),
          ),
        ),
      ),
    )
}

export const findWorkspaceBySlug = function findWorkspaceBySlug(
  db: D1Database,
  slug: string,
): Effect.Effect<Workspace | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findWorkspaceBySlug', findWorkspaceBySlugSql, { slug })
    .pipe(
      Effect.flatMap((row) =>
        row
          ? decodeWorkspaceBrand('findWorkspaceBySlug', row.brand).pipe(
              Effect.map((brand) => ({
                brand,
                createdAt: row.created_at,
                id: row.id,
                name: row.name,
                slug: row.slug,
              })),
            )
          : Effect.succeed(undefined),
      ),
    )
}

/**
 * Return the membership relation. The app decides what its role permits.
 *
 * @param {D1Database} db The D1 connection used for this query.
 * @param {string} workspaceId The workspace identifier used in the request.
 * @param {string} userId The user whose membership is being checked.
 * @returns {Effect.Effect<WorkspaceMemberRelation | undefined, DataQueryError>} An effect that reads the relation when it exists.
 */
export const findWorkspaceMembership = function findWorkspaceMembership(
  db: D1Database,
  workspaceId: string,
  userId: string,
): Effect.Effect<WorkspaceMemberRelation | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findWorkspaceMembership', findWorkspaceMembershipSql, { userId, workspaceId })
    .pipe(
      Effect.flatMap((row) =>
        row
          ? decodeWorkspaceRole('findWorkspaceMembership', row.role).pipe(
              Effect.map((role) => ({
                joinedAt: row.joinedAt,
                role,
                userId: row.userId,
                workspaceId: row.workspaceId,
              })),
            )
          : Effect.succeed(undefined),
      ),
    )
}

export const listWorkspaceMembers = function listWorkspaceMembers(
  db: D1Database,
  workspaceId: string,
): Effect.Effect<WorkspaceMember[], DataQueryError> {
  return d1Queries(db)
    .run('listWorkspaceMembers', listWorkspaceMembersSql, { workspaceId })
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, ({ role, ...row }) =>
          decodeWorkspaceRole('listWorkspaceMembers', role).pipe(
            Effect.map((decodedRole) => ({ ...row, role: decodedRole })),
          ),
        ),
      ),
    )
}

export const readWorkspaceBrand = function readWorkspaceBrand(
  db: D1Database,
  workspaceId: string,
): Effect.Effect<WorkspaceBrand | undefined, DataQueryError> {
  return d1Queries(db)
    .run('readWorkspaceBrand', readWorkspaceBrandSql, { workspaceId })
    .pipe(
      Effect.flatMap((row) =>
        row ? decodeWorkspaceBrand('readWorkspaceBrand', row.brand) : Effect.succeed(undefined),
      ),
    )
}

/**
 * Secret token hashes/values are deliberately absent from this projection.
 *
 * @param {D1Database} db The D1 connection used for this query.
 * @param {string} workspaceId The workspace identifier used in the request.
 * @returns {Effect.Effect<WorkspaceTokenMetadata[], DataQueryError>} An effect that reads the workspace token metadata.
 */
export const listWorkspaceTokenMetadata = function listWorkspaceTokenMetadata(
  db: D1Database,
  workspaceId: string,
): Effect.Effect<WorkspaceTokenMetadata[], DataQueryError> {
  return d1Queries(db)
    .run('listWorkspaceTokenMetadata', listWorkspaceTokenMetadataSql, { workspaceId })
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          decodeStringArrayJson('listWorkspaceTokenMetadata', row.scopes).pipe(
            Effect.map((scopes) => {
              const token: WorkspaceTokenMetadata = {
                createdAt: row.createdAt,
                id: row.id,
                name: row.name,
                scopes,
              }
              if (Predicate.isNotNullish(row.lastUsedAt)) {
                token.lastUsedAt = row.lastUsedAt
              }
              if (Predicate.isNotNullish(row.expiresAt)) {
                token.expiresAt = row.expiresAt
              }
              return token
            }),
          ),
        ),
      ),
    )
}
