import { Array, Effect, Iterable, Predicate, Schema, String, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { MAX_MESSAGE_LENGTH } from '#contracts/inputs/agent-messages.ts'
import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { ClaimFilesSchema, ListFileClaimsSchema, ReleaseFilesSchema } from '#contracts/inputs/file-claims.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands, sqlNullable } from '#db/reylo.ts'
import { listFileClaimsQuery, loadActiveClaimsByPath } from '#services/file-claim-queries.ts'
import type { ActiveClaim, FileClaim, ReleasedClaim } from '#services/file-claim-queries.ts'

import { assertIssueAccess } from './access.ts'
import { assertAgentSessionAccess, touchAgentHeartbeatIfLive } from './agent-identity.ts'
import { buildPostMessageStatements } from './agent-messages.ts'
import { ConflictError } from './errors.ts'
import { buildReleaseByIdsStatements, chunk, releaseValidatedFiles } from './file-claim-releases.ts'
import { resolveVisibleProject } from './projects.ts'
import { broadcastWorkspaceEvent } from './realtime.ts'
import releaseFileClaimsForAgentQuery from './sql/release-file-claims-for-agent.sql'
import type { ServiceCtx } from './types.ts'

const EXCLUSIVE_MINIMUM_TTL_SECONDS = 0

export const parseFileClaimTtlSeconds = function parseFileClaimTtlSeconds(raw: string | undefined): number {
  const duration = Number(raw)
  return Number.isFinite(duration) && duration > EXCLUSIVE_MINIMUM_TTL_SECONDS ? duration : SECONDS_PER_DAY
}

type DisplacedClaim = ReleasedClaim & { live: boolean }

interface FileClaimResult {
  created: FileClaim[]
  overridden: DisplacedClaim[]
  reclaimed: DisplacedClaim[]
}

// 6 cols/row
const CLAIM_INSERT_CHUNK_SIZE = 10
// 9 cols/row
const CONFLICT_INSERT_CHUNK_SIZE = 8

const formatPathList = function formatPathList(paths: string[], overhead: number): string {
  const max = MAX_MESSAGE_LENGTH - overhead
  const firstPath = 0
  const nextPath = 1
  const append = (index: number, prefix: string): string => {
    if (index === paths.length) {
      return prefix
    }
    const remaining = paths.length - index
    const separator = prefix ? ', ' : ''
    const next = `${prefix}${separator}"${paths[index]}"`
    const tail = remaining > nextPath ? `, …and ${remaining - nextPath} more` : ''
    return next.length + tail.length > max
      ? `${prefix}${separator}…and ${remaining} more`
      : append(index + nextPath, next)
  }
  return append(firstPath, '')
}

const formatClaimOverrideMessage = function formatClaimOverrideMessage(
  paths: string[],
  render: (list: string) => string,
): string {
  const overhead = render('').length
  const pathList = formatPathList(paths, overhead)
  return render(pathList)
}

const buildConflictInsertStatements = Effect.fn('buildConflictInsertStatements')(function* (
  ctx: ServiceCtx,
  {
    contended,
    issueId,
    agentId,
    now,
    forced,
  }: {
    contended: { path: string; existing: ActiveClaim }[]
    issueId: string
    agentId: string | undefined
    now: number
    forced: boolean
  },
): Effect.fn.Return<D1PreparedStatement[], unknown, SecureRandom.SecureRandom> {
  const cryptoService = yield* SecureRandom.SecureRandom
  const rows = yield* Effect.forEach(contended, ({ path, existing }) =>
    cryptoService.uuidV4().pipe(
      Effect.map((id) => ({
        forced: Number(forced),
        holdingAgentId: sqlNullable(existing.agentId),
        holdingIssueId: existing.issueId,
        id,
        occurredAt: now,
        path,
        rejectedAgentId: sqlNullable(agentId),
        rejectedIssueId: issueId,
        workspaceId: ctx.workspaceId,
      })),
    ),
  )
  return chunk(rows, CONFLICT_INSERT_CHUNK_SIZE).map((rowChunk) => {
    const placeholders = rowChunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')
    const params = rowChunk.flatMap((row) => [
      row.id,
      row.workspaceId,
      row.path,
      row.rejectedIssueId,
      row.rejectedAgentId,
      row.holdingIssueId,
      row.holdingAgentId,
      row.forced,
      row.occurredAt,
    ])
    return ctx.db
      .prepare(
        `INSERT INTO claim_conflicts (id, workspace_id, path, rejected_issue_id, rejected_agent_id, holding_issue_id, holding_agent_id, forced, occurred_at) VALUES ${placeholders}`,
      )
      .bind(...params)
  })
})

const buildClaimInsertStatements = function buildClaimInsertStatements(
  ctx: ServiceCtx,
  rows: FileClaim[],
): D1PreparedStatement[] {
  return chunk(rows, CLAIM_INSERT_CHUNK_SIZE).map((rowChunk) => {
    const placeholders = rowChunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')
    const params = rowChunk.flatMap((row) => [
      row.id,
      row.workspaceId,
      row.issueId,
      sqlNullable(row.agentId),
      row.path,
      row.claimedAt,
    ])
    return ctx.db
      .prepare(
        `INSERT INTO issue_file_claims (id, workspace_id, issue_id, agent_id, path, claimed_at) VALUES ${placeholders}`,
      )
      .bind(...params)
  })
}

const authorizeClaimHolders = async function authorizeClaimHolders(
  ctx: ServiceCtx,
  claimsByPath: Map<string, ActiveClaim>,
  force: boolean | undefined,
): Promise<void> {
  await globalThis.Array.fromAsync(new Set(claimsByPath.values().map((claim) => claim.issueId)), async (issue) =>
    assertIssueAccess(ctx, issue, force === true ? 'edit' : 'read'),
  )
}

const rejectContendedClaims = Effect.fn('rejectContendedClaims')(function* (
  ctx: ServiceCtx,
  {
    force,
    contended,
    statements,
    issueId,
    agentId,
    now,
  }: {
    force: boolean | undefined
    contended: { path: string; existing: ActiveClaim }[]
    statements: D1PreparedStatement[]
    issueId: string
    agentId: string | undefined
    now: number
  },
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  if (force !== true && Array.isArrayNonEmpty(contended)) {
    statements.push(...(yield* buildConflictInsertStatements(ctx, { contended, issueId, agentId, now, forced: false })))
    yield* d1Commands(ctx.db).batch(statements)
    const [first] = contended
    const holderMessage = `Path "${first.path}" is held by issue ${first.existing.issueId}`
    yield* Effect.fail(
      new ConflictError(
        `${holderMessage}${isNonEmptyText(first.existing.agentId) ? ` (agent ${first.existing.agentId})` : ''}`,
      ),
    )
  }
})

const buildOverrides = Effect.fn('buildOverrides')(function* (
  ctx: ServiceCtx,
  {
    force,
    contended,
    statements,
    issueId,
    agentId,
    now,
  }: {
    force: boolean | undefined
    contended: { path: string; existing: ActiveClaim }[]
    statements: D1PreparedStatement[]
    issueId: string
    agentId: string | undefined
    now: number
  },
): Effect.fn.Return<DisplacedClaim[], unknown, SecureRandom.SecureRandom> {
  const overridden: DisplacedClaim[] = []
  if (force === true && Array.isArrayNonEmpty(contended)) {
    const displacedPaths = new Map<string, string[]>()
    Iterable.forEach(contended, ({ path, existing }) => {
      overridden.push({ ...existing, releasedAt: now, releaseReason: 'overridden' })
      const list = displacedPaths.get(existing.issueId) ?? []
      list.push(path)
      displacedPaths.set(existing.issueId, list)
    })
    statements.push(
      ...buildReleaseByIdsStatements(ctx, {
        ids: contended.map(({ existing }) => existing.id),
        releasedAt: now,
        releaseReason: 'overridden',
      }),
      ...(yield* buildConflictInsertStatements(ctx, { contended, issueId, agentId, now, forced: true })),
    )
    const messages: { scope: string; agentId?: string; body: string }[] = []
    Iterable.forEach(displacedPaths, ([displacedIssueId, displacedIssuePaths]) => {
      const toHolder = (list: string): string => `force-claimed ${list}, overriding issue ${displacedIssueId}`
      const toDisplaced = (list: string): string => `issue ${issueId} force-claimed ${list}, which this issue held`
      messages.push(
        {
          scope: `issue:${issueId}`,
          agentId,
          body: formatClaimOverrideMessage(displacedIssuePaths, toHolder),
        },
        {
          scope: `issue:${displacedIssueId}`,
          agentId,
          body: formatClaimOverrideMessage(displacedIssuePaths, toDisplaced),
        },
      )
    })
    statements.push(...(yield* buildPostMessageStatements(ctx, messages)))
  }

  return overridden
})

const prepareStaleReleases = function prepareStaleReleases(
  ctx: ServiceCtx,
  { claimsByPath, now }: { claimsByPath: Map<string, ActiveClaim>; now: number },
): { reclaimed: FileClaimResult['reclaimed']; statements: D1PreparedStatement[] } {
  const stale: ActiveClaim[] = []
  Iterable.forEach(claimsByPath, ([path, claim]) => {
    if (!claim.live) {
      stale.push(claim)
      claimsByPath.delete(path)
    }
  })
  const reclaimed = stale.map((claim) => ({ ...claim, releasedAt: now, releaseReason: 'expired' }))

  const statements: D1PreparedStatement[] = buildReleaseByIdsStatements(ctx, {
    ids: stale.map((claim) => claim.id),
    releasedAt: now,
    releaseReason: 'expired',
  })

  return { reclaimed, statements }
}

const authorizeClaimAgent = async function authorizeClaimAgent(
  ctx: ServiceCtx,
  agentId: string | undefined,
): Promise<void> {
  if (Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId)) {
    await assertAgentSessionAccess(ctx, agentId)
    await touchAgentHeartbeatIfLive(ctx, agentId)
  }
}

const createClaimRows = Effect.fn('createClaimRows')(function* (
  workspaceId: string,
  paths: string[],
  { issueId, agentId, now }: { issueId: string; agentId: string | undefined; now: number },
) {
  const cryptoService = yield* SecureRandom.SecureRandom
  return yield* Effect.forEach(paths, (path) =>
    cryptoService.uuidV4().pipe(
      Effect.map((id) => ({
        id,
        workspaceId,
        issueId,
        ...(Predicate.isNotNullish(agentId) && { agentId }),
        path,
        claimedAt: now,
      })),
    ),
  )
})

const decodeClaimFiles = Schema.decodeUnknownResult(ClaimFilesSchema)
const decodeListFileClaims = Schema.decodeUnknownResult(ListFileClaimsSchema)
const decodeReleaseFiles = Schema.decodeUnknownResult(ReleaseFilesSchema)

export const claimFiles = Effect.fn('claimFiles')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<FileClaimResult, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodeClaimFiles, raw)
  const { issueId, agentId, force } = data
  const paths = [...new Set(data.paths)]

  const projectId = yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertIssueAccess(ctx, issueId, 'edit'),
  })
  yield* Effect.tryPromise({ catch: identity, try: async () => authorizeClaimAgent(ctx, agentId) })

  const now = currentEpochSeconds()
  const claimsByPath = yield* loadActiveClaimsByPath(ctx, paths, now)

  yield* Effect.tryPromise({ catch: identity, try: async () => authorizeClaimHolders(ctx, claimsByPath, force) })

  const { reclaimed, statements } = prepareStaleReleases(ctx, { claimsByPath, now })

  const contended = paths.flatMap((path) => {
    const existing = claimsByPath.get(path)
    return Predicate.isNotNullish(existing) ? [{ path, existing }] : []
  })

  yield* rejectContendedClaims(ctx, { force, contended, statements, issueId, agentId, now })

  const overridden = yield* buildOverrides(ctx, { force, contended, statements, issueId, agentId, now })

  const created = yield* createClaimRows(ctx.workspaceId, paths, { issueId, agentId, now })
  statements.push(...buildClaimInsertStatements(ctx, created))

  yield* d1Commands(ctx.db).batch(statements)

  yield* Effect.promise(async () =>
    broadcastWorkspaceEvent(ctx, {
      type: 'claims.created',
      projectId,
      data: { issueId, agentId, paths, count: created.length },
    }),
  )

  return { created, overridden, reclaimed }
}, Effect.uninterruptible)

export const releaseClaimsForAgent = async function releaseClaimsForAgent(
  ctx: ServiceCtx,
  agentId: string,
): Promise<void> {
  await releaseFileClaimsForAgentQuery.run(ctx.db, {
    agentId,
    releasedAt: currentEpochSeconds(),
    workspaceId: ctx.workspaceId,
  })
}

export const buildReleaseClaimsForClosedIssueStatement = function buildReleaseClaimsForClosedIssueStatement(
  ctx: ServiceCtx,
  issueId: string,
): D1PreparedStatement {
  return ctx.db
    .prepare(
      "UPDATE issue_file_claims SET release_reason = 'issue_closed', released_at = ? WHERE workspace_id = ? AND issue_id = ? AND released_at IS NULL",
    )
    .bind(currentEpochSeconds(), ctx.workspaceId, issueId)
}

export const listFileClaims = Effect.fn('listFileClaims')(function* (ctx: ServiceCtx, raw: unknown) {
  const data = yield* decodeEffectWith(decodeListFileClaims, raw)
  const { issueId, path, includeStale } = data
  const projectId = isNonEmptyText(data.projectId) ? yield* resolveVisibleProject(ctx, data.projectId) : undefined
  return yield* listFileClaimsQuery(ctx, { includeStale, issueId, path, projectId })
})

export const releaseFiles = Effect.fn('releaseFiles')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<Awaited<ReturnType<typeof releaseValidatedFiles>>, unknown> {
  const data = yield* decodeEffectWith(decodeReleaseFiles, raw)
  return yield* Effect.tryPromise({
    catch: identity,
    try: async () => releaseValidatedFiles(ctx, { ...data, paths: [...data.paths] }),
  })
})
