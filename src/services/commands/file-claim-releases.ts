import { Array, Effect, Iterable, Predicate, String } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { readFileClaim } from '#services/file-claim-queries.ts'
import type { FileClaim, ReleasedClaim } from '#services/file-claim-queries.ts'

import { assertIssueAccess, assertProjectAccess } from './access.ts'
import { assertAgentSessionAccess } from './agent-identity.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import findClaimsToReleaseByPathsAndIssueQuery from './sql/find-claims-to-release-by-paths-and-issue.sql'
import findClaimsToReleaseByPathsQuery from './sql/find-claims-to-release-by-paths.sql'
import type { ServiceCtx } from './types.ts'

type ProjectClaim = FileClaim & { projectId: string }

const ID_CHUNK_SIZE = 90

export const chunk = function chunk<T>(items: T[], size: number): T[][] {
  if (Array.isReadonlyArrayEmpty(items)) {
    return []
  }
  const batchCount = Math.ceil(items.length / size)
  return Array.makeBy(batchCount, (batchIndex): T[] => {
    const offset = batchIndex * size
    return items.slice(offset, offset + size)
  })
}

export const buildReleaseByIdsStatements = function buildReleaseByIdsStatements(
  ctx: ServiceCtx,
  release: { ids: string[]; releasedAt: number; releaseReason: string },
): D1PreparedStatement[] {
  const { ids, releasedAt, releaseReason } = release
  return chunk(ids, ID_CHUNK_SIZE).map((idChunk) => {
    const placeholders = idChunk.map(() => '?').join(', ')
    return ctx.db
      .prepare(
        `UPDATE issue_file_claims SET released_at = ?, release_reason = ? WHERE workspace_id = ? AND id IN (${placeholders}) AND released_at IS NULL RETURNING id`,
      )
      .bind(releasedAt, releaseReason, ctx.workspaceId, ...idChunk)
  })
}

const releasedIdsFrom = function releasedIdsFrom(results: D1Result<{ id: string }>[]): Set<string> {
  return new Set(results.flatMap((result) => result.results.map((row) => row.id)))
}

const findClaimsToRelease = async function findClaimsToRelease(
  ctx: ServiceCtx,
  { paths, issueId }: { paths: string[]; issueId: string | undefined },
): Promise<ProjectClaim[]> {
  if (Array.isArrayEmpty(paths)) {
    return []
  }
  const pathsJson = JSON.stringify(paths)
  const rows =
    Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)
      ? await findClaimsToReleaseByPathsAndIssueQuery.run(ctx.db, {
          issueId,
          pathsJson,
          workspaceId: ctx.workspaceId,
        })
      : await findClaimsToReleaseByPathsQuery.run(ctx.db, {
          pathsJson,
          workspaceId: ctx.workspaceId,
        })
  return rows.map(({ id, projectId, ...claim }) =>
    Object.assign(readFileClaim({ ...claim, id: id ?? '' }), { projectId }),
  )
}

const authorizeClaimsToRelease = Effect.fn('authorizeClaimsToRelease')(function* (
  ctx: ServiceCtx,
  toRelease: Awaited<ReturnType<typeof findClaimsToRelease>>,
) {
  yield* Effect.forEach(
    new Set(toRelease.map((claim) => claim.projectId)),
    (projectId) => assertProjectAccess(ctx, projectId, { mode: 'edit', projectLoadedFromWorkspaceRow: true }),
    { discard: true },
  )
  const agentIds = new Set(
    toRelease.flatMap(({ agentId }) =>
      Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId) ? [agentId] : [],
    ),
  )
  yield* Effect.forEach(
    agentIds,
    (agentId) => assertAgentSessionAccess(ctx, agentId, { allowAdministrativeOverride: true }),
    { discard: true },
  )
})

const broadcastReleases = async function broadcastReleases(
  ctx: ServiceCtx,
  {
    releasedRows,
    issueId,
    paths,
    count,
  }: {
    releasedRows: ProjectClaim[]
    issueId: string | undefined
    paths: string[]
    count: number
  },
): Promise<void> {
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
    await globalThis.Array.fromAsync(grouped, async ([projectId, projectPaths]) =>
      broadcastWorkspaceEvent(ctx, {
        type: 'claims.released',
        projectId,
        data: { issueId, paths: projectPaths, count: projectPaths.length },
      }),
    )
  }
}

const releasedClaimResults = function releasedClaimResults(releasedRows: ProjectClaim[], now: number): ReleasedClaim[] {
  return releasedRows.map(({ projectId: _projectId, ...columns }) => ({
    ...columns,
    releasedAt: now,
    releaseReason: 'released',
  }))
}

export const releaseValidatedFiles = Effect.fn('releaseValidatedFiles')(function* (
  ctx: ServiceCtx,
  { paths, issueId }: { paths: string[]; issueId?: string },
) {
  if (Predicate.isNotNullish(issueId) && String.isNonEmpty(issueId)) {
    yield* assertIssueAccess(ctx, issueId, 'edit')
  }

  const now = currentEpochSeconds()
  const toRelease = yield* Effect.promise(async () => findClaimsToRelease(ctx, { paths, issueId }))

  if (Array.isArrayEmpty(toRelease)) {
    return { released: [] as ReleasedClaim[], count: 0 }
  }

  yield* authorizeClaimsToRelease(ctx, toRelease)

  const releaseStatements = buildReleaseByIdsStatements(ctx, {
    ids: toRelease.map((claim) => claim.id),
    releasedAt: now,
    releaseReason: 'released',
  })
  const releasedIds = releasedIdsFrom(
    yield* Effect.promise(async () => ctx.db.batch<{ id: string }>(releaseStatements)),
  )

  const releasedRows = toRelease.filter((row) => releasedIds.has(row.id))
  if (Array.isArrayEmpty(releasedRows)) {
    return { released: [] as ReleasedClaim[], count: 0 }
  }
  const released = releasedClaimResults(releasedRows, now)

  yield* Effect.promise(async () => broadcastReleases(ctx, { releasedRows, issueId, paths, count: released.length }))

  return fieldsInOrder([
    ['released', released],
    ['count', released.length],
  ])
})
