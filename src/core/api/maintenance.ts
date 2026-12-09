import { Effect, Fiber, Result, identity, String, Array, Predicate, Schema, Number, Option } from 'effect'

import type { ServiceCtx } from '#commands/types.ts'
import { purgeExpiredWikiPages, WIKI_TRASH_RETENTION_SECONDS } from '#commands/wiki.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import type { CoreEnvironment } from '#core/environment.ts'

import { purgeOAuthPage } from './oauth-purge.ts'

const FTS_DEDUPE_ONCE_KV_KEY = 'maint:fts-dedupe-0065'
const EXCLUSIVE_MIN_RETENTION_DAYS = 0
const RETENTION_CHUNK_SIZE = 500
const RETENTION_MAX_CHUNKS_PER_CATEGORY = 20
const NO_ROWS_DELETED = 0
const RETENTION_CHUNKS_PER_STEP = 1
const DEFAULT_WIKI_NOTIFICATION_RETENTION_DAYS = 90
const DEFAULT_AGENT_SESSION_RETENTION_DAYS = 90
const DEFAULT_ACTIVITY_RETENTION_DAYS = 365
const WIKI_TRASH_PURGE_CURSOR_KV_KEY = 'cron:wiki-trash-purge:cursor'
const WIKI_TRASH_SUBREQUEST_BUDGET = 100
const WIKI_TRASH_MIN_BUDGET_TO_START_WORKSPACE = 45
const WikiTrashCursor = Schema.Struct({ workspaceIds: Schema.Array(Schema.Unknown) })

export const runFtsDedupeOnce = Effect.fn('runFtsDedupeOnce')(function* (env: CoreEnvironment): Effect.fn.Return<void> {
  const outcome = yield* Effect.result(
    Effect.gen(function* () {
      const marker = yield* Effect.tryPromise({
        catch: identity,
        try: async () => env.KV.get(FTS_DEDUPE_ONCE_KV_KEY),
      })
      if (Predicate.isNotNullish(marker) && String.isNonEmpty(marker)) {
        return
      }
      yield* Effect.tryPromise({
        catch: identity,
        try: async () =>
          env.DB.prepare(`UPDATE OR IGNORE wiki_pages SET search_rowid = (
      SELECT MAX(rowid) FROM wiki_fts WHERE page_id = wiki_pages.id) WHERE search_rowid IS NULL`).run(),
      })
      const result = yield* Effect.tryPromise({
        catch: identity,
        try: async () =>
          env.DB.prepare(
            'DELETE FROM wiki_fts WHERE rowid NOT IN (SELECT search_rowid FROM wiki_pages WHERE search_rowid IS NOT NULL)',
          ).run(),
      })
      yield* Effect.tryPromise({
        catch: identity,
        try: async () => env.KV.put(FTS_DEDUPE_ONCE_KV_KEY, '1'),
      })
      hostDiagnostics.log('one-off wiki_fts dedupe complete (PROJ-816)', { deleted: result.meta.changes })
    }),
  )
  if (Result.isFailure(outcome)) {
    hostDiagnostics.error('one-off wiki_fts dedupe failed (PROJ-816)', { error: outcome.failure })
  }
})

const retentionCutoff = function retentionCutoff(raw: string | undefined, defaultDays: number): number {
  const days = Predicate.isString(raw) && String.isNonEmpty(raw.trim()) ? globalThis.Number(raw) : globalThis.Number.NaN
  return (
    currentEpochSeconds() -
    (globalThis.Number.isFinite(days) && days > EXCLUSIVE_MIN_RETENTION_DAYS ? days : defaultDays) * SECONDS_PER_DAY
  )
}

const deleteExpiredInChunks = Effect.fn('deleteExpiredInChunks')(function* (
  db: D1Database,
  target: RetentionTarget,
  progress: RetentionProgress,
): Effect.fn.Return<number, unknown> {
  const { params, table, whereSql } = target
  const result = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      db
        .prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${whereSql} LIMIT ?)`)
        .bind(...params, RETENTION_CHUNK_SIZE)
        .run(),
  })
  const { changes } = result.meta
  const totalDeleted = progress.totalDeleted + changes
  if (changes < RETENTION_CHUNK_SIZE || progress.chunksRemaining === RETENTION_CHUNKS_PER_STEP) {
    return totalDeleted
  }
  return yield* deleteExpiredInChunks(db, target, {
    chunksRemaining: progress.chunksRemaining - RETENTION_CHUNKS_PER_STEP,
    totalDeleted,
  })
})

const detachExpiredAgentSessions = Effect.fn('detachExpiredAgentSessions')(function* (
  db: D1Database,
  target: RetentionTarget,
): Effect.fn.Return<void, unknown> {
  const expiring = `SELECT id FROM agent_sessions WHERE ${target.whereSql}`
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      db.batch(
        [
          `UPDATE agent_messages SET agent_id = NULL WHERE agent_id IN (${expiring})`,
          `UPDATE issue_file_claims SET agent_id = NULL WHERE agent_id IN (${expiring})`,
          `UPDATE claim_conflicts SET rejected_agent_id = NULL WHERE rejected_agent_id IN (${expiring})`,
          `UPDATE claim_conflicts SET holding_agent_id = NULL WHERE holding_agent_id IN (${expiring})`,
          `UPDATE wip_cap_denials SET agent_session_id = NULL WHERE agent_session_id IN (${expiring})`,
        ].map((sql) => db.prepare(sql).bind(...target.params)),
      ),
  })
})

export const purgeExpiredRetentionData = Effect.fn('purgeExpiredRetentionData')(function* (
  env: CoreEnvironment,
): Effect.fn.Return<void> {
  const failures: string[] = []
  const categories = [
    {
      name: 'wiki_notifications',
      table: 'wiki_notifications',
      whereSql: 'created_at < ?',
      params: [retentionCutoff(env.WIKI_NOTIFICATION_RETENTION_DAYS, DEFAULT_WIKI_NOTIFICATION_RETENTION_DAYS)],
    },
    {
      name: 'agent_sessions',
      table: 'agent_sessions',
      // Released leases remain indefinitely because historical flow metrics consume them.
      whereSql: `status = 'ended' AND ended_at IS NOT NULL AND ended_at < ?
        AND NOT EXISTS (SELECT 1 FROM issue_leases l WHERE l.agent_session_id = agent_sessions.id)`,
      params: [retentionCutoff(env.AGENT_SESSION_RETENTION_DAYS, DEFAULT_AGENT_SESSION_RETENTION_DAYS)],
    },
    {
      name: 'activity',
      table: 'activity',
      whereSql: 'created_at < ?',
      params: [retentionCutoff(env.ACTIVITY_RETENTION_DAYS, DEFAULT_ACTIVITY_RETENTION_DAYS)],
    },
  ]
  const results = yield* Effect.forEach(categories, (category) =>
    Effect.gen(function* () {
      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          if (category.table === 'agent_sessions') {
            yield* detachExpiredAgentSessions(env.DB, category)
          }
          return yield* deleteExpiredInChunks(env.DB, category, {
            chunksRemaining: RETENTION_MAX_CHUNKS_PER_CATEGORY,
            totalDeleted: NO_ROWS_DELETED,
          })
        }),
      )
      if (Result.isFailure(outcome)) {
        failures.push(category.name)
        hostDiagnostics.error('scheduled retention purge failed', {
          category: category.name,
          error: outcome.failure,
        })
        return Option.none<Readonly<[string, number]>>()
      }
      return Option.some([category.name, outcome.success] as const)
    }),
  )
  const counts = Object.fromEntries(Array.getSomes(results))
  hostDiagnostics.log('scheduled retention purge complete', { deleted: counts, failed: failures })
})

export const purgeExpiredOAuthData = Effect.fn('purgeExpiredOAuthData')(function* (
  env: CoreEnvironment,
): Effect.fn.Return<void> {
  const outcome = yield* Effect.result(
    Effect.gen(function* () {
      const [{ OAuthProvider }, { providerOptions }] = yield* Effect.tryPromise({
        catch: identity,
        try: async () =>
          Promise.all([import('@cloudflare/workers-oauth-provider'), import('#contracts/oauth-provider.ts')]),
      })
      const oauthProvider = new OAuthProvider(
        providerOptions<Pick<CoreEnvironment, 'OAUTH_KV'>>({
          fetch: () => new Response('Not found', { status: 404 }),
        }),
      )
      const result = yield* purgeOAuthPage(env, oauthProvider)
      hostDiagnostics.log('scheduled OAuth purge complete', {
        done: result.done,
        phase: result.phase,
        nextPhase: result.nextPhase,
        kvCalls: result.kvCalls,
        grantsPurged: result.grantsPurged,
        tokensPurged: result.tokensPurged,
      })
    }),
  )
  if (Result.isFailure(outcome)) {
    hostDiagnostics.error('scheduled OAuth purge failed', { error: outcome.failure })
  }
})

/**
 * Count database requests as they execute.
 *
 * @param {D1Database} db Native D1 binding used for the maintenance work.
 * @param {SubrequestBudget} budget Counter shared by the current purge run.
 * @returns {D1Database} A D1 wrapper that preserves native preparation, binding and execution.
 */
const wrapD1WithBudget = function wrapD1WithBudget(db: D1Database, budget: SubrequestBudget): D1Database {
  const spend = async function spend<A>(run: () => Promise<A>): Promise<A> {
    budget.used = Number.increment(budget.used)
    return run()
  }
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  const meter = function meter(statement: D1PreparedStatement): D1PreparedStatement {
    const metered = new Proxy(statement, {
      get(target, property, receiver): unknown {
        if (property === 'bind') {
          return (...values: unknown[]) => meter(target.bind(...values))
        }
        if (property === 'all') {
          return async () => spend(async () => target.all())
        }
        if (property === 'run') {
          return async () => spend(async () => target.run())
        }
        if (property === 'first') {
          return async <T>(columnName?: string) =>
            spend(async () => (Predicate.isNullish(columnName) ? target.first<T>() : target.first<T>(columnName)))
        }
        if (property === 'raw') {
          return async <T>(options?: { columnNames: true } | { columnNames?: false }) =>
            spend<T[] | [string[], ...T[]]>(async () =>
              options?.columnNames === true ? target.raw<T>(options) : target.raw<T>(options),
            )
        }
        const original: unknown = Reflect.get(target, property, receiver)
        return Predicate.isFunction(original) ? original.bind(target) : original
      },
    })
    originals.set(metered, statement)
    return metered
  }
  return new Proxy(db, {
    get(target, property, receiver): unknown {
      if (property === 'prepare') {
        return (sql: string) => meter(target.prepare(sql))
      }
      if (property === 'batch') {
        return async (statements: D1PreparedStatement[]) =>
          spend(async () => target.batch(statements.map((statement) => originals.get(statement) ?? statement)))
      }
      const original: unknown = Reflect.get(target, property, receiver)
      return Predicate.isFunction(original) ? original.bind(target) : original
    },
  })
}

const wrapCallsWithBudget = function wrapCallsWithBudget<T extends object>(target: T, budget: SubrequestBudget): T {
  return new Proxy(target, {
    get(object, property, receiver): unknown {
      const original: unknown = Reflect.get(object, property, receiver)
      if (!Predicate.isFunction(original)) {
        return original
      }
      return (...args: unknown[]): unknown => {
        budget.used = Number.increment(budget.used)
        return original.apply(object, args)
      }
    },
  })
}

const loadCursor = Effect.fn('loadCursor')(function* (
  kv: KVNamespace,
): Effect.fn.Return<string[] | undefined, unknown> {
  const raw = yield* Effect.tryPromise({
    catch: identity,
    try: async () => kv.get(WIKI_TRASH_PURGE_CURSOR_KV_KEY),
  })
  if (Predicate.isNullish(raw) || String.isEmpty(raw)) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Schema.is(WikiTrashCursor)(parsed)) {
      return undefined
    }
    return parsed.workspaceIds.filter(Predicate.isString)
  } catch {
    return undefined
  }
})

const drainWikiTrashQueue = Effect.fn('drainWikiTrashQueue')(function* (
  env: CoreEnvironment,
  remaining: string[],
  budget: SubrequestBudget,
) {
  const progress = { purged: 0, failedWorkspaces: new Set<string>() }
  while (
    remaining.length > progress.failedWorkspaces.size &&
    budget.limit - budget.used >= WIKI_TRASH_MIN_BUDGET_TO_START_WORKSPACE
  ) {
    const [id] = remaining
    if (progress.failedWorkspaces.has(id)) {
      remaining.shift()
      remaining.push(id)
    } else {
      const usedBefore = budget.used
      const ctx: ServiceCtx = {
        db: wrapD1WithBudget(env.DB, budget),
        kv: env.KV,
        r2: wrapCallsWithBudget(env.R2, budget),
        workspaceId: id,
        userId: 'cron',
        role: 'owner',
      }
      const result = yield* Effect.result(purgeExpiredWikiPages(ctx))
      if (Result.isFailure(result)) {
        progress.failedWorkspaces.add(id)
        hostDiagnostics.error('scheduled wiki trash purge failed for one workspace', {
          workspaceId: id,
          error: result.failure,
        })
      } else {
        progress.purged = Number.increment(progress.purged)
      }
      remaining.shift()
      if (Result.isFailure(result) || result.success.moreExpired) {
        remaining.push(id)
      }
      if (budget.used === usedBefore) {
        break
      }
    }
  }
  return progress
})

export const purgeAllWorkspacesExpiredWikiPages = Effect.fn('purgeAllWorkspacesExpiredWikiPages')(function* (
  env: CoreEnvironment,
): Effect.fn.Return<void> {
  const outcome = yield* Effect.result(
    Effect.gen(function* () {
      const budget: SubrequestBudget = { limit: WIKI_TRASH_SUBREQUEST_BUDGET, used: 0 }
      const kv = wrapCallsWithBudget(env.KV, budget)
      const cursor = yield* loadCursor(kv)
      const { results } = yield* Effect.tryPromise({
        catch: identity,
        try: async () =>
          wrapD1WithBudget(env.DB, budget)
            .prepare(
              'SELECT DISTINCT workspace_id AS id FROM wiki_pages WHERE deleted_at IS NOT NULL AND deleted_at < ?',
            )
            .bind(currentEpochSeconds() - WIKI_TRASH_RETENTION_SECONDS)
            .all<{ id: string }>(),
      })
      const remaining = [...new Set([...(cursor ?? []), ...results.map((row) => row.id)])]
      const { purged, failedWorkspaces } = yield* drainWikiTrashQueue(env, remaining, budget)
      yield* Effect.tryPromise({
        catch: identity,
        try: async () =>
          Array.isArrayEmpty(remaining)
            ? kv.delete(WIKI_TRASH_PURGE_CURSOR_KV_KEY)
            : kv.put(WIKI_TRASH_PURGE_CURSOR_KV_KEY, JSON.stringify({ workspaceIds: remaining })),
      })
      hostDiagnostics.log('scheduled wiki trash purge complete', {
        purgedWorkspaces: purged,
        failedWorkspaces: failedWorkspaces.size,
        remainingWorkspaces: remaining.length,
        subrequestsUsed: budget.used,
      })
    }),
  )
  if (Result.isFailure(outcome)) {
    hostDiagnostics.error('scheduled wiki trash purge failed', { error: outcome.failure })
  }
})

/**
 * Run Core maintenance with the existing budgets and continuation policy.
 *
 * @param {CoreEnvironment} env Core bindings used by the scheduled jobs.
 * @returns {Effect.Effect<void, unknown>} The completion of the four maintenance jobs.
 */
export const runMaintenance = (env: CoreEnvironment): Effect.Effect<void, unknown> => {
  const jobs = [
    purgeAllWorkspacesExpiredWikiPages(env),
    purgeExpiredOAuthData(env),
    purgeExpiredRetentionData(env),
    runFtsDedupeOnce(env),
  ]
  // Report the first failure while allowing every job that has started to finish.
  return Effect.forEach(jobs, Effect.forkDetach({ startImmediately: true })).pipe(
    Effect.flatMap(Fiber.joinAll),
    Effect.catchDefect(Effect.fail),
    Effect.asVoid,
  )
}

type RetentionTarget = Readonly<{
  params: unknown[]
  table: string
  whereSql: string
}>

type RetentionProgress = Readonly<{ chunksRemaining: number; totalDeleted: number }>

interface SubrequestBudget {
  limit: number
  used: number
}
