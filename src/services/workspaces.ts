import { and, asc, desc, eq } from 'drizzle-orm'
import { Effect, Predicate, Schema } from 'effect'

import { drizzle, schema } from '#db'
import type { WorkspaceBrand } from '#db'
import { d1Queries } from '#db/reylo.ts'

import { DataQueryError, queryEffect } from './errors.ts'
import findWorkspaceBySlugSql from './sql/find-workspace-by-slug.sql'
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
  return queryEffect('listWorkspaces', () =>
    drizzle(db, { schema })
      .select({
        id: schema.workspaces.id,
        name: schema.workspaces.name,
        slug: schema.workspaces.slug,
        createdAt: schema.workspaces.createdAt,
        role: schema.workspaceMembers.role,
      })
      .from(schema.workspaces)
      .innerJoin(schema.workspaceMembers, eq(schema.workspaceMembers.workspaceId, schema.workspaces.id))
      .where(eq(schema.workspaceMembers.userId, userId))
      .orderBy(asc(schema.workspaces.name)),
  )
}

const WorkspaceBrandJson = Schema.fromJsonString(
  Schema.Struct({
    accent: Schema.optionalKey(Schema.String),
    displayName: Schema.optionalKey(Schema.String),
    fontFamily: Schema.optionalKey(Schema.String),
    fontUrl: Schema.optionalKey(Schema.String),
    logoR2Key: Schema.optionalKey(Schema.String),
    onAccent: Schema.optionalKey(Schema.String),
  }),
)

const decodeWorkspaceBrand = Schema.decodeEffect(WorkspaceBrandJson)

export const findWorkspaceBySlug = function findWorkspaceBySlug(
  db: D1Database,
  slug: string,
): Effect.Effect<Workspace | undefined, DataQueryError> {
  return d1Queries(db)
    .run('findWorkspaceBySlug', findWorkspaceBySlugSql, { slug })
    .pipe(
      Effect.flatMap((row) =>
        row
          ? decodeWorkspaceBrand(row.brand).pipe(
              Effect.mapError((cause) => new DataQueryError({ cause, operation: 'findWorkspaceBySlug' })),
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
  return queryEffect('findWorkspaceMembership', async () =>
    drizzle(db, { schema })
      .select()
      .from(schema.workspaceMembers)
      .where(and(eq(schema.workspaceMembers.workspaceId, workspaceId), eq(schema.workspaceMembers.userId, userId)))
      .get(),
  )
}

export const listWorkspaceMembers = function listWorkspaceMembers(
  db: D1Database,
  workspaceId: string,
): Effect.Effect<WorkspaceMember[], DataQueryError> {
  return queryEffect('listWorkspaceMembers', () =>
    drizzle(db, { schema })
      .select({
        id: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        avatarUrl: schema.users.avatarUrl,
        role: schema.workspaceMembers.role,
        joinedAt: schema.workspaceMembers.joinedAt,
      })
      .from(schema.workspaceMembers)
      .innerJoin(schema.users, eq(schema.users.id, schema.workspaceMembers.userId))
      .where(eq(schema.workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(schema.workspaceMembers.joinedAt)),
  )
}

export const readWorkspaceBrand = function readWorkspaceBrand(
  db: D1Database,
  workspaceId: string,
): Effect.Effect<WorkspaceBrand | undefined, DataQueryError> {
  return queryEffect('readWorkspaceBrand', async () => {
    const row = await drizzle(db, { schema })
      .select({ brand: schema.workspaces.brand })
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, workspaceId))
      .get()
    return row?.brand ?? undefined
  })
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
  return queryEffect('listWorkspaceTokenMetadata', async () => {
    const rows = await drizzle(db, { schema })
      .select({
        id: schema.apiTokens.id,
        name: schema.apiTokens.name,
        scopes: schema.apiTokens.scopes,
        lastUsedAt: schema.apiTokens.lastUsedAt,
        expiresAt: schema.apiTokens.expiresAt,
        createdAt: schema.apiTokens.createdAt,
      })
      .from(schema.apiTokens)
      .where(eq(schema.apiTokens.workspaceId, workspaceId))
      .orderBy(desc(schema.apiTokens.createdAt))
    return rows.map(({ lastUsedAt, expiresAt, ...row }) => {
      const token: WorkspaceTokenMetadata = row
      if (Predicate.isNotNullish(lastUsedAt)) {
        token.lastUsedAt = lastUsedAt
      }
      if (Predicate.isNotNullish(expiresAt)) {
        token.expiresAt = expiresAt
      }
      return token
    })
  })
}
