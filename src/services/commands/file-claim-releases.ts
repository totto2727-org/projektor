import { and, eq, inArray, isNull } from 'drizzle-orm'
import { String, Array, Iterable, Predicate } from 'effect'
import { flattenError } from 'zod'

import { ReleaseFilesSchema } from '#contracts/inputs/file-claims.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { assertIssueAccess, assertProjectAccess } from './access.ts'
import { assertAgentSessionAccess } from './agent-identity.ts'
import { ValidationError } from './errors.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import { selectInChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'

type FileClaimRow = typeof schema.issueFileClaims.$inferSelect
type ReleasedClaim = Omit<FileClaimRow, 'releasedAt' | 'releaseReason'> & {
  releaseReason: string
  releasedAt: number
}

// Single-param-per-item IN-list chunk size for id-keyed UPDATEs, mirroring services/sql.ts.
const ID_CHUNK_SIZE = 90

export const toD1Statement = function toD1Statement(
  ctx: ServiceCtx,
  query: Readonly<{ sql: string; params: unknown[] }>,
): D1PreparedStatement {
  return ctx.db.prepare(query.sql).bind(...query.params)
}

export const chunk = function chunk<T>(items: Readonly<T[]>, size: number): T[][] {
  if (Array.isReadonlyArrayEmpty(items)) {
    return []
  }
  const batchCount = Math.ceil(items.length / size)
  return Array.makeBy(batchCount, (batchIndex): T[] => {
    const offset = batchIndex * size
    return items.slice(offset, offset + size)
  })
}

/*
 * Builds (without executing) the UPDATEs that release a set of claims by id, all with the
 * same releasedAt/reason — used for stale-holder reclaim, force-override release and
 * releaseFiles. The workspace and still-active guards mean a claim another request
 * released in the meantime is left as that request wrote it; RETURNING id lets the
 * caller report only the rows this batch actually released (releasedIdsFrom below).
 */
export const buildReleaseByIdsStatements = function buildReleaseByIdsStatements(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  ids: Readonly<string[]>,
  now: number,
  reason: string,
): D1PreparedStatement[] {
  return chunk(ids, ID_CHUNK_SIZE).map((idChunk) => {
    const update = orm.update(schema.issueFileClaims).set({ releaseReason: reason, releasedAt: now })
    const activeClaims = and(
      eq(schema.issueFileClaims.workspaceId, ctx.workspaceId),
      inArray(schema.issueFileClaims.id, idChunk),
      isNull(schema.issueFileClaims.releasedAt),
    )
    const query = update.where(activeClaims).returning({ id: schema.issueFileClaims.id }).toSQL()
    return toD1Statement(ctx, query)
  })
}

const releasedIdsFrom = function releasedIdsFrom(results: Readonly<D1Result<{ id: string }>[]>): Set<string> {
  return new Set(results.flatMap((result) => result.results.map((row) => row.id)))
}

const findClaimsToRelease = async function findClaimsToRelease(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  { paths, issueId }: { paths: string[]; issueId: string | undefined },
): Promise<(FileClaimRow & { projectId: string })[]> {
  // Keep project and session checks in first-seen order across the path groups.
  return selectInChunks(orm, paths, (pathChunk) => {
    const conditions = [
      eq(schema.issueFileClaims.workspaceId, ctx.workspaceId),
      inArray(schema.issueFileClaims.path, pathChunk),
      isNull(schema.issueFileClaims.releasedAt),
    ]
    if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)) {
      conditions.push(eq(schema.issueFileClaims.issueId, issueId))
    }
    return orm
      .select({
        id: schema.issueFileClaims.id,
        workspaceId: schema.issueFileClaims.workspaceId,
        issueId: schema.issueFileClaims.issueId,
        agentId: schema.issueFileClaims.agentId,
        path: schema.issueFileClaims.path,
        claimedAt: schema.issueFileClaims.claimedAt,
        releasedAt: schema.issueFileClaims.releasedAt,
        releaseReason: schema.issueFileClaims.releaseReason,
        projectId: schema.issues.projectId,
      })
      .from(schema.issueFileClaims)
      .innerJoin(schema.issues, eq(schema.issueFileClaims.issueId, schema.issues.id))
      .where(and(...conditions))
  })
}

const authorizeClaimsToRelease = async function authorizeClaimsToRelease(
  ctx: ServiceCtx,
  toRelease: Awaited<ReturnType<typeof findClaimsToRelease>>,
): Promise<void> {
  // oxlint-disable-next-line rules/no-for-loops -- Check projects in first-seen order before checking sessions or releasing claims.
  for (const projectId of new Set(toRelease.map((claim) => claim.projectId))) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- A denied project must stop later project and session checks and release writes.
    await assertProjectAccess(ctx, projectId, 'edit', { projectLoadedFromWorkspaceRow: true })
  }

  // oxlint-disable-next-line rules/no-for-loops -- Check each distinct nonempty agent in first-seen order before releasing claims.
  for (const agentId of new Set(toRelease.map((claim) => claim.agentId))) {
    if (Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- A denied session must stop later session queries and release writes.
      await assertAgentSessionAccess(ctx, agentId, { allowAdministrativeOverride: true })
    }
  }
}

const broadcastReleases = async function broadcastReleases(
  ctx: ServiceCtx,
  {
    releasedRows,
    issueId,
    paths,
    count,
  }: {
    releasedRows: (FileClaimRow & { projectId: string })[]
    issueId: string | undefined
    paths: string[]
    count: number
  },
): Promise<void> {
  /*
   * Stamp projectId on the broadcast. When issueId is provided there is exactly one
   * project; otherwise released rows may span projects, so fan out one event per project.
   */
  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)) {
    await broadcastWorkspaceEvent(ctx, {
      type: 'claims.released',
      projectId: releasedRows[0].projectId,
      data: { issueId, paths, count },
    })
  } else {
    const grouped = new Map<string, string[]>()
    Iterable.forEach(releasedRows, (row) => {
      const list = grouped.get(row.projectId) ?? []
      list.push(row.path)
      grouped.set(row.projectId, list)
    })
    // oxlint-disable-next-line rules/no-for-loops -- Dispatch one release event per project in the order its first released claim was returned.
    for (const [projectId, projectPaths] of grouped) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Register each delivery with waitUntil before the next dispatch, or await settlement when waitUntil is absent.
      await broadcastWorkspaceEvent(ctx, {
        type: 'claims.released',
        projectId,
        data: { issueId, paths: projectPaths, count: projectPaths.length },
      })
    }
  }
}

const releasedClaimResults = function releasedClaimResults(
  releasedRows: (FileClaimRow & { projectId: string })[],
  now: number,
): ReleasedClaim[] {
  return releasedRows.map(({ projectId: _projectId, ...columns }) => ({
    ...columns,
    releasedAt: now,
    releaseReason: 'released',
  }))
}

export const releaseFiles = async function releaseFiles(
  ctx: ServiceCtx,
  raw: unknown,
): Promise<{ count: number; released: ReleasedClaim[] }> {
  const result = ReleaseFilesSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { paths, issueId } = result.data
  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)) {
    await assertIssueAccess(ctx, issueId, 'edit')
  }

  const orm = drizzle(ctx.db, { schema })
  const now = currentEpochSeconds()

  const toRelease = await findClaimsToRelease(orm, ctx, { paths, issueId })

  if (Array.isArrayEmpty(toRelease)) {
    return { released: [], count: 0 }
  }

  await authorizeClaimsToRelease(ctx, toRelease)

  const releaseStatements = buildReleaseByIdsStatements(
    ctx,
    orm,
    toRelease.map((claim) => claim.id),
    now,
    'released',
  )
  const releasedIds = releasedIdsFrom(await ctx.db.batch<{ id: string }>(releaseStatements))

  /*
   * Every field is already known from the read above — the released row is just that
   * snapshot with releasedAt/releaseReason applied, so no re-SELECT is needed (PROJ-864).
   * Only rows this batch actually released count: one released by a concurrent request
   * between the read and the batch is someone else's release.
   */
  const releasedRows = toRelease.filter((row) => releasedIds.has(row.id))
  if (Array.isArrayEmpty(releasedRows)) {
    return { released: [], count: 0 }
  }
  const released = releasedClaimResults(releasedRows, now)

  await broadcastReleases(ctx, { releasedRows, issueId, paths, count: released.length })

  return fieldsInOrder([
    ['released', released],
    ['count', released.length],
  ])
}
