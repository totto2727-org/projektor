import { Schema, Iterable, Predicate } from 'effect'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { claimFiles, releaseFiles } from '#commands/file-claims.ts'
/*
 * PROJ-864: claim_files/release_files batch their per-path writes into a constant number
 * of db.batch() calls instead of issuing 1-2+ D1 round trips per path (100 paths measured
 * at 209 queries before this fix). This test proves it two ways: a direct round-trip count
 * (proxying the shared command's native D1 fixture so a standalone execution counts once,
 * and a whole db.batch() call counts once) plus a separate native REST behavioural check.
 * Query budgets cover shared domain work, not private Core authentication overhead.
 * Conflict/force/stale semantics remain asserted at 100-path scale.
 */
import { ApiResults } from '#contracts/api-results.ts'
import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { createFixtureServiceContext, authHeaders, seedIssue, seedIssueFixture } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

const UPDATE_CLAIMS_PATTERN = new RegExp(`^${asciiCaseInsensitiveSource('update "issue_file_claims"')}`, 'u')

/**
 * Counts D1 round trips: each statement executed on its own (via .run()/.all()/.get()/.raw(),
 * however drizzle or hand-written code invokes it) counts once, and each env.DB.batch() call
 * counts once regardless of how many statements it carries — mirroring the fact that D1's
 * batch API sends every statement in the array over the wire in a single request.
 *
 * @returns {ReturnType<typeof trackD1RoundTrips>} Functions to inspect the number of round trips and restore the original database methods.
 */
const trackD1RoundTrips = function trackD1RoundTrips(): { count: () => number; restore: () => void } {
  const recordStatement = vi.fn<() => void>()
  const origPrepare = env.DB.prepare.bind(env.DB)
  const EXEC_METHODS = new Set(['run', 'all', 'get', 'first', 'raw'])

  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop, receiver): unknown {
        const value: unknown = Reflect.get(target, prop, receiver)
        if (!Predicate.isFunction(value)) {
          return value
        }
        if (prop === 'bind') {
          return (...args: unknown[]) => wrapStmt(target.bind(...args))
        }
        if (Predicate.isString(prop) && EXEC_METHODS.has(prop)) {
          return (...args: unknown[]) => {
            recordStatement()
            const result: unknown = Reflect.apply(value, target, args)
            return result
          }
        }
        return value.bind(target)
      },
    })

  vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => wrapStmt(origPrepare(sql)))
  const batch = vi.spyOn(env.DB, 'batch')

  return {
    count: () => recordStatement.mock.calls.length + batch.mock.calls.length,
    restore: () => {
      vi.restoreAllMocks()
    },
  }
}

const rejectedClaimState = async function rejectedClaimState(issueId: string): Promise<{
  fresh: number | undefined
  stale: string | null | undefined
  conflicts: number | undefined
}> {
  // All-or-nothing: none of the fresh paths were claimed.
  const fresh = await env.DB.prepare('SELECT COUNT(*) AS n FROM issue_file_claims WHERE path = ?')
    .bind('src/rfresh-0.ts')
    .first<{ n: number }>()

  /*
   * The stale claim was still reclaimed even though the overall request was rejected —
   * documented pre-existing behaviour (reclaim happens before conflict evaluation).
   */
  const staleRow = await env.DB.prepare('SELECT release_reason FROM issue_file_claims WHERE path = ?')
    .bind('src/rstale-0.ts')
    .first<{ release_reason: string | null }>()

  // Every contended path recorded a conflict row.
  const conflicts = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM claim_conflicts WHERE rejected_issue_id = ? AND forced = 0',
  )
    .bind(issueId)
    .first<{ n: number }>()
  return { fresh: fresh?.n, stale: staleRow?.release_reason, conflicts: conflicts?.n }
}

const seedReleaseBatch = async function seedReleaseBatch(): Promise<
  Awaited<ReturnType<typeof seedIssueFixture>> & { paths: string[]; claimRes: Response }
> {
  const fixture = await seedIssueFixture()
  const { token, slug, issueId } = fixture
  const paths = Array.from({ length: 100 }, (_value, index) => `src/release-${index}.ts`)

  const claimRes = await fetchNativeApi('http://localhost/api/file-claims', {
    body: JSON.stringify({ issueId, paths }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  return { ...fixture, paths, claimRes }
}

const seedStaleClaim = async function seedStaleClaim(
  workspaceId: string,
  issueId: string,
  path: string,
): Promise<void> {
  const agentId = await runTestEffect(fixtureUuid)
  const now = currentEpochSeconds()
  // 200s > 120s TTL — stale, but status stays 'active'
  await env.DB.prepare(
    `INSERT INTO agent_sessions
				(id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at)
			 VALUES (?, ?, NULL, NULL, 'stale-holder', 'agent', 'active', ?, ?, NULL)`,
  )
    .bind(agentId, workspaceId, now, now - 200)
    .run()
  await env.DB.prepare(
    `INSERT INTO issue_file_claims
				(id, workspace_id, issue_id, agent_id, path, claimed_at, released_at, release_reason)
			 VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
  )
    .bind(await runTestEffect(fixtureUuid), workspaceId, issueId, agentId, path, now)
    .run()
}

const seedLiveClaim = async function seedLiveClaim(workspaceId: string, issueId: string, path: string): Promise<void> {
  const now = currentEpochSeconds()
  // A NULL agentId: an agentless claim is live until its claim TTL expires.
  await env.DB.prepare(
    `INSERT INTO issue_file_claims
				(id, workspace_id, issue_id, agent_id, path, claimed_at, released_at, release_reason)
			 VALUES (?, ?, ?, NULL, ?, ?, NULL, NULL)`,
  )
    .bind(await runTestEffect(fixtureUuid), workspaceId, issueId, path, now)
    .run()
}

const seedClaimBatch = async function seedClaimBatch(
  prefix: string,
): Promise<Awaited<ReturnType<typeof seedIssueFixture>> & { paths: string[] }> {
  const fixture = await seedIssueFixture()
  const { workspaceId, projectId, userId } = fixture
  const holder = await seedIssue(workspaceId, projectId, userId, { title: 'Holder' })

  const conflictPaths = Array.from({ length: 10 }, (_value, index) => `src/${prefix}conflict-${index}.ts`)
  const stalePaths = Array.from({ length: 5 }, (_value, index) => `src/${prefix}stale-${index}.ts`)
  const freshPaths = Array.from({ length: 85 }, (_value, index) => `src/${prefix}fresh-${index}.ts`)
  const paths = [...conflictPaths, ...stalePaths, ...freshPaths]

  await runInOrder(conflictPaths, async (path): Promise<void> => {
    await seedLiveClaim(workspaceId, holder.id, path)
  })
  await runInOrder(stalePaths, async (path): Promise<void> => {
    await seedStaleClaim(workspaceId, holder.id, path)
  })

  return { ...fixture, paths }
}

describe('covers PROJ-864: claim_files/release_files write batching', () => {
  afterEach(() => vi.restoreAllMocks())

  test('overrides contended and reclaims stale paths through native REST', async () => {
    const { token, slug, issueId, paths } = await seedClaimBatch('')
    expect(paths).toHaveLength(100)
    const res = await fetchNativeApi('http://localhost/api/file-claims', {
      body: JSON.stringify({ issueId, paths, force: true }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)
    const body = await readNativeJson(res, ApiResults.apiClaimFiles)
    expect({
      created: body.created.length,
      overridden: body.overridden.length,
      reclaimed: body.reclaimed.length,
    }).toStrictEqual({ created: 100, overridden: 10, reclaimed: 5 })
  })

  test('overrides contended and reclaims stale paths through shared command', async () => {
    const { workspaceId, userId, issueId, paths } = await seedClaimBatch('')
    expect(paths).toHaveLength(100)
    const tracker = trackD1RoundTrips()
    const body = await runTestEffect(
      claimFiles(createFixtureServiceContext({ workspaceId, userId, role: 'member' }), {
        issueId,
        paths,
        force: true,
      }),
    )
    const roundTrips = tracker.count()
    tracker.restore()
    expect({
      created: body.created.length,
      overridden: body.overridden.length,
      reclaimed: body.reclaimed.length,
    }).toStrictEqual({ created: 100, overridden: 10, reclaimed: 5 })
    expect(roundTrips).toBeGreaterThan(0)
    expect(roundTrips).toBeLessThanOrEqual(10)
  })

  test('rejects conflicting paths without claiming fresh paths through native REST', async () => {
    const { token, slug, issueId, paths } = await seedClaimBatch('r')
    const res = await fetchNativeApi('http://localhost/api/file-claims', {
      body: JSON.stringify({ issueId, paths }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(409)

    await expect(rejectedClaimState(issueId)).resolves.toStrictEqual({ fresh: 0, stale: 'expired', conflicts: 10 })
  })

  test('rejects conflicting paths without claiming fresh paths through shared command', async () => {
    const { workspaceId, userId, issueId, paths } = await seedClaimBatch('r')
    const tracker = trackD1RoundTrips()
    const ctx = createFixtureServiceContext({ workspaceId, userId, role: 'member' })
    await expect(runTestEffect(claimFiles(ctx, { issueId, paths }))).rejects.toMatchObject({ kind: 'conflict' })
    const roundTrips = tracker.count()
    tracker.restore()
    expect(roundTrips).toBeGreaterThan(0)
    expect(roundTrips).toBeLessThanOrEqual(10)

    await expect(rejectedClaimState(issueId)).resolves.toStrictEqual({ fresh: 0, stale: 'expired', conflicts: 10 })
  })
  /*
   * Native REST preserves observable behavior. The paired command case measures
   * actual D1 calls because public-isolate spies cannot observe private Core execution.
   */

  test('releases 100 claimed paths through native REST', async () => {
    const { token, slug, issueId, paths, claimRes } = await seedReleaseBatch()
    expect(claimRes.status).toBe(201)
    const res = await fetchNativeApi('http://localhost/api/file-claims/release', {
      body: JSON.stringify({ issueId, paths }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(200)
    const bodyShape = Schema.Struct({
      count: Schema.Number,
      released: Schema.Array(Schema.Struct({ path: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.count).toBe(100)
  })

  test('releases 100 claimed paths through shared command', async () => {
    const { workspaceId, userId, issueId, paths, claimRes } = await seedReleaseBatch()
    expect(claimRes.status).toBe(201)
    const tracker = trackD1RoundTrips()
    const body = await releaseFiles(createFixtureServiceContext({ workspaceId, userId, role: 'member' }), {
      issueId,
      paths,
    })
    const roundTrips = tracker.count()
    tracker.restore()
    expect(body.count).toBe(100)
    expect(roundTrips).toBeGreaterThan(0)
    expect(roundTrips).toBeLessThanOrEqual(8)
  })

  test('release reports only claims it actually released (a concurrent release is left alone)', async () => {
    const { token, slug, issueId, workspaceId, userId } = await seedIssueFixture()
    const paths = Array.from({ length: 5 }, (_value, index) => `src/race-${index}.ts`)
    const claimRes = await fetchNativeApi('http://localhost/api/file-claims', {
      body: JSON.stringify({ issueId, paths }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(claimRes.status).toBe(201)

    /*
     * Native REST creation above remains an observable integration check. Inject this
     * deterministic race at the shared command boundary: public-isolate spies cannot
     * modify the private Core Worker's DB methods across the service binding.
     * Simulate another request releasing one claim between releaseFiles' read and its
     * write batch. Armed when the release UPDATE is prepared (i.e. after the read), so
     * the auth middleware's own batch() calls earlier in the request don't trigger it.
     */
    const origPrepare = env.DB.prepare.bind(env.DB)
    const origBatch = env.DB.batch.bind(env.DB)
    let armed = false
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
      if (UPDATE_CLAIMS_PATTERN.test(sql)) {
        armed = true
      }
      return origPrepare(sql)
    })
    vi.spyOn(env.DB, 'batch').mockImplementation(async (stmts: D1PreparedStatement[]) => {
      if (armed) {
        armed = false
        await origPrepare("UPDATE issue_file_claims SET released_at = 1, release_reason = 'expired' WHERE path = ?")
          .bind('src/race-0.ts')
          .run()
      }
      return origBatch(stmts)
    })
    const ctx = createFixtureServiceContext({
      workspaceId,
      userId,
      role: 'member',
    })
    const body = await releaseFiles(ctx, { issueId, paths })
    vi.restoreAllMocks()

    expect(body.count).toBe(4)
    expect(body.released.map((claim) => claim.path)).not.toContain('src/race-0.ts')
    const raced = await env.DB.prepare('SELECT released_at, release_reason FROM issue_file_claims WHERE path = ?')
      .bind('src/race-0.ts')
      .first()
    expect(raced).toStrictEqual({ release_reason: 'expired', released_at: 1 })
    const observed = await fetchNativeApi('http://localhost/api/file-claims?includeStale=true', {
      headers: authHeaders(token, slug),
    })
    expect(observed.status).toBe(200)
    const listedShape = Schema.Struct({
      items: Schema.Array(Schema.Struct({ path: Schema.String, releaseReason: Schema.String })).pipe(Schema.mutable),
    })
    const listed = await readNativeJson(observed, listedShape)
    expect(listed.items.filter((claim) => paths.includes(claim.path))).toHaveLength(0)
  })

  test('claiming the same path twice in one request claims it once', async () => {
    const { token, slug, issueId } = await seedIssueFixture()
    const res = await fetchNativeApi('http://localhost/api/file-claims', {
      body: JSON.stringify({ issueId, paths: ['src/b.ts', 'src/a.ts', 'src/b.ts'] }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
    const bodyShape = Schema.Struct({
      created: Schema.Array(Schema.Struct({ path: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.created.map((claim) => claim.path)).toStrictEqual(['src/b.ts', 'src/a.ts'])
  })

  test('force-claim notifications stay within the 5,000-char message cap', async () => {
    expect.hasAssertions()
    const { token, slug, workspaceId, projectId, userId, issueId } = await seedIssueFixture()
    const holder = await seedIssue(workspaceId, projectId, userId, { title: 'Holder' })
    // 100 paths of ~300 chars: the untruncated path list alone would be ~30,000 chars.
    const paths = Array.from(
      { length: 100 },
      (_value, index) => `src/${'deep/'.repeat(58)}file-${String(index).padStart(3, '0')}.ts`,
    )
    await runInOrder(paths, async (path): Promise<void> => {
      await seedLiveClaim(workspaceId, holder.id, path)
    })

    const res = await fetchNativeApi('http://localhost/api/file-claims', {
      body: stringifyOrderedFields([
        ['issueId', issueId],
        ['paths', paths],
        ['force', true],
      ]),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)

    const messages = await env.DB.prepare('SELECT scope, body FROM agent_messages WHERE scope IN (?, ?) ORDER BY scope')
      .bind(`issue:${issueId}`, `issue:${holder.id}`)
      .all<{ scope: string; body: string }>()
    expect(messages.results).toHaveLength(2)
    Iterable.forEach(messages.results, (result) => {
      expect(result.body.length).toBeLessThanOrEqual(5000)
      expect(result.body).toContain(`"${paths[0]}"`)
      expect(result.body).toMatch(/…and \d+ more/u)
    })
  })
})
