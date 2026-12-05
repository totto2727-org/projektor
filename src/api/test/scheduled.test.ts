import { MutableRef, Predicate, String } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { currentEpochSeconds } from '#contracts/time.ts'
import {
  purgeAllWorkspacesExpiredWikiPages,
  purgeExpiredRetentionData,
  runFtsDedupeOnce,
} from '#core/api/maintenance.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runIndexedInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedAgentLease, seedFixture, seedIssueFixture, seedUser, seedWorkspace } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { IdAndSlugResponse, readNativeJson } from './response-json.ts'

/*
 * PROJ-865: counts every real D1 statement execution (.all/.first/.raw/.run, .batch as
 * one) and every R2/KV call made through a wrapped `env`, so a test can assert on the
 * actual number of subrequests a call made — independent of (and a check on) the
 * production code's own internal budget accounting in worker.ts.
 */
const countSubrequests = function countSubrequests(realEnv: typeof env): { env: typeof env; count: () => number } {
  const used = MutableRef.make(0)
  const bump = (): void => {
    MutableRef.update(used, (count) => count + 1)
  }
  const wrapD1 = (db: D1Database): D1Database =>
    new Proxy(db, {
      get(dbTarget, dbProp, dbReceiver): unknown {
        if (dbProp === 'prepare') {
          return (sql: string) => {
            const stmt = Reflect.get(dbTarget, 'prepare', dbReceiver).call(dbTarget, sql)
            return new Proxy(stmt, {
              get(stmtTarget, stmtProp, stmtReceiver): unknown {
                if (stmtProp === 'bind') {
                  return (...args: unknown[]) => {
                    const bound = Reflect.get(stmtTarget, 'bind', stmtReceiver).call(stmtTarget, ...args)
                    return new Proxy(bound, {
                      get(boundTarget, boundProp, boundReceiver): unknown {
                        const orig: unknown = Reflect.get(boundTarget, boundProp, boundReceiver)
                        if (!Predicate.isFunction(orig)) {
                          return orig
                        }
                        if (Predicate.isString(boundProp) && ['all', 'first', 'raw', 'run'].includes(boundProp)) {
                          return async (...parameters: unknown[]): Promise<unknown> => {
                            bump()
                            return await orig.apply(boundTarget, parameters)
                          }
                        }
                        return orig.bind(boundTarget)
                      },
                    })
                  }
                }
                const orig: unknown = Reflect.get(stmtTarget, stmtProp, stmtReceiver)
                return Predicate.isFunction(orig) ? orig.bind(stmtTarget) : orig
              },
            })
          }
        }
        if (dbProp === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            bump()
            const result = await Reflect.get(dbTarget, 'batch', dbReceiver).call(dbTarget, statements)
            return result
          }
        }
        const orig: unknown = Reflect.get(dbTarget, dbProp, dbReceiver)
        return Predicate.isFunction(orig) ? orig.bind(dbTarget) : orig
      },
    })
  const wrapCalls = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(proxyTarget, prop, receiver) {
        const orig = Reflect.get(proxyTarget, prop, receiver)
        if (!Predicate.isFunction(orig)) {
          return orig
        }
        return (...args: unknown[]): unknown => {
          bump()
          return orig.apply(proxyTarget, args)
        }
      },
    })

  const wrappedEnv = {
    ...realEnv,
    DB: wrapD1(realEnv.DB),
    R2: wrapCalls(realEnv.R2),
    KV: wrapCalls(realEnv.KV),
  }
  return { env: wrappedEnv, count: () => MutableRef.get(used) }
}

const runBudgetedWikiPurge = async function runBudgetedWikiPurge(
  initialPages: number,
  countRemainingPages: () => Promise<number>,
): Promise<{ iterations: number; remainingPages: number }> {
  const progress = { iterations: 0, remainingPages: initialPages }
  while (progress.remainingPages > 0 && progress.iterations < 20) {
    const { env: countedEnv, count } = countSubrequests(env)
    // oxlint-disable-next-line eslint/no-await-in-loop -- Await this cron fire before checking its subrequest budget and querying outstanding pages.
    await runTestEffect(purgeAllWorkspacesExpiredWikiPages(countedEnv))
    expect(count()).toBeLessThanOrEqual(100)
    progress.iterations += 1
    // oxlint-disable-next-line eslint/no-await-in-loop -- The count after this fire determines whether another fire is needed.
    progress.remainingPages = await countRemainingPages()
  }
  return progress
}

const fetchAfterRateLimitReset = async function fetchAfterRateLimitReset(
  url: string,
  opts?: RequestInit,
): Promise<Response> {
  await resetRateLimits()
  return fetchNativeApi(url, opts)
}

/*
 * PROJ-496: the Workers Cron Trigger itself can't be exercised locally (no local cron
 * firing in dev/test), so this calls the exported `purgeAllWorkspacesExpiredWikiPages`
 * helper directly — the same function the `scheduled` handler in worker.ts invokes on
 * its daily fire — with the real test env, mirroring how the REST/MCP purge tests seed
 * and backdate trash.
 */
describe('scheduled wiki trash purge (PROJ-496)', () => {
  test('purges expired trash across every workspace, leaving unexpired trash untouched', async () => {
    const {
      token,
      workspace: { slug },
    } = await seedFixture({ role: 'admin' })
    const other = await seedFixture({ role: 'admin' })

    const pageRes = await fetchAfterRateLimitReset('http://localhost/api/wiki', {
      method: 'POST',
      headers: authHeaders(token, slug),
      body: JSON.stringify({ content: 'content', title: 'Scheduled Purge Page' }),
    })
    const page = await readNativeJson(pageRes, IdAndSlugResponse)
    await fetchAfterRateLimitReset(`http://localhost/api/wiki/${page.slug}`, {
      method: 'DELETE',
      headers: authHeaders(token, slug),
    })
    await env.DB.prepare('UPDATE wiki_pages SET deleted_at = ? WHERE id = ?')
      .bind(currentEpochSeconds() - 31 * 24 * 60 * 60, page.id)
      .run()

    const otherPageRes = await fetchAfterRateLimitReset('http://localhost/api/wiki', {
      method: 'POST',
      headers: authHeaders(other.token, other.workspace.slug),
      body: JSON.stringify({ content: 'content', title: 'Scheduled Purge Other Page' }),
    })
    const otherPage = await readNativeJson(otherPageRes, IdAndSlugResponse)
    await fetchAfterRateLimitReset(`http://localhost/api/wiki/${otherPage.slug}`, {
      method: 'DELETE',
      headers: authHeaders(other.token, other.workspace.slug),
    })
    // Not backdated — still inside the retention window.

    await runTestEffect(purgeAllWorkspacesExpiredWikiPages(env))

    await expect(env.DB.prepare('SELECT id FROM wiki_pages WHERE id = ?').bind(page.id).first()).resolves.toBeNull()
    await expect(
      env.DB.prepare('SELECT id FROM wiki_pages WHERE id = ?').bind(otherPage.id).first(),
    ).resolves.not.toBeNull()
  })

  test('does not throw when a workspace has no expired trash', async () => {
    await seedFixture({ role: 'admin' })
    await expect(runTestEffect(purgeAllWorkspacesExpiredWikiPages(env))).resolves.toBeUndefined()
  })
})

/*
 * PROJ-869: retention for wiki_notifications, ended agent_sessions (only ones no
 * issue_leases row references), and the activity log — each pruned only once past its own
 * window, and left alone otherwise. issue_leases is never pruned by age (post-review
 * correction): flow metrics read old leases for lease-held time and lease expiries.
 */
const DAY = 24 * 60 * 60
type AgentLease = Awaited<ReturnType<typeof seedAgentLease>>
const seedRetentionNotifications = async function seedRetentionNotifications(
  workspaceId: string,
  userId: string,
): Promise<{ expiredNotificationId: string; freshNotificationId: string }> {
  // Table wiki_notifications: one older than 90 days, one recent.
  const expiredNotificationId = await runTestEffect(fixtureUuid)
  const freshNotificationId = await runTestEffect(fixtureUuid)
  await env.DB.prepare(
    `INSERT INTO wiki_notifications
			   (id, workspace_id, user_id, page_id, page_slug, page_title, action, actor_id, summary, created_at)
			 VALUES (?, ?, ?, 'p1', 'p1', 'P1', 'updated', NULL, 'x', ?)`,
  )
    .bind(expiredNotificationId, workspaceId, userId, currentEpochSeconds() - 91 * DAY)
    .run()
  await env.DB.prepare(
    `INSERT INTO wiki_notifications
			   (id, workspace_id, user_id, page_id, page_slug, page_title, action, actor_id, summary, created_at)
			 VALUES (?, ?, ?, 'p2', 'p2', 'P2', 'updated', NULL, 'x', ?)`,
  )
    .bind(freshNotificationId, workspaceId, userId, currentEpochSeconds() - DAY)
    .run()

  return { expiredNotificationId, freshNotificationId }
}
const seedRetentionSessions = async function seedRetentionSessions(
  workspaceId: string,
  issueId: string,
): Promise<{ expiredNoLeaseId: string; expiredWithLease: AgentLease; live: AgentLease }> {
  /* Table agent_sessions: one ended 91 days ago with NO lease (should be purged), one ended
   * 91 days ago that STILL has a lease (must survive — flow metrics need it), one live. */
  const expiredNoLeaseId = await runTestEffect(fixtureUuid)
  await env.DB.prepare(
    `INSERT INTO agent_sessions
			   (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at)
			 VALUES (?, ?, NULL, NULL, 'no-lease-session', 'agent', 'ended', ?, ?, ?)`,
  )
    .bind(
      expiredNoLeaseId,
      workspaceId,
      currentEpochSeconds() - 100 * DAY,
      currentEpochSeconds() - 100 * DAY,
      currentEpochSeconds() - 91 * DAY,
    )
    .run()

  const expiredWithLease = await seedAgentLease(workspaceId, issueId, { live: false })
  await env.DB.prepare('UPDATE agent_sessions SET ended_at = ? WHERE id = ?')
    .bind(currentEpochSeconds() - 91 * DAY, expiredWithLease.agentSessionId)
    .run()
  await env.DB.prepare('UPDATE issue_leases SET released_at = ? WHERE id = ?')
    .bind(currentEpochSeconds() - 91 * DAY, expiredWithLease.leaseId)
    .run()
  const live = await seedAgentLease(workspaceId, issueId, { live: true })

  return { expiredNoLeaseId, expiredWithLease, live }
}
const seedRetentionActivity = async function seedRetentionActivity(
  workspaceId: string,
  issueId: string,
  userId: string,
): Promise<{ expiredActivityId: string; freshActivityId: string }> {
  // Activity: one older than 1 year, one recent.
  const expiredActivityId = await runTestEffect(fixtureUuid)
  const freshActivityId = await runTestEffect(fixtureUuid)
  await env.DB.prepare(
    `INSERT INTO activity (id, workspace_id, entity_type, entity_id, actor_id, action, diff, created_at)
			 VALUES (?, ?, 'issue', ?, ?, 'updated', NULL, ?)`,
  )
    .bind(expiredActivityId, workspaceId, issueId, userId, currentEpochSeconds() - 366 * DAY)
    .run()
  await env.DB.prepare(
    `INSERT INTO activity (id, workspace_id, entity_type, entity_id, actor_id, action, diff, created_at)
			 VALUES (?, ?, 'issue', ?, ?, 'updated', NULL, ?)`,
  )
    .bind(freshActivityId, workspaceId, issueId, userId, currentEpochSeconds() - DAY)
    .run()

  return { expiredActivityId, freshActivityId }
}
const expectRetainedSessions = async function expectRetainedSessions(
  expiredNoLeaseId: string,
  expiredWithLease: AgentLease,
  live: AgentLease,
): Promise<void> {
  // The lease-less expired session is purged.
  await expect(
    env.DB.prepare('SELECT id FROM agent_sessions WHERE id = ?').bind(expiredNoLeaseId).first(),
  ).resolves.toBeNull()

  /*
   * PROJ-869 (must-fix): an old ended session that STILL has a lease survives, and so
   * does its lease — issue_leases is never pruned by age, and the NOT EXISTS clause on
   * agent_sessions keeps any session a lease still references.
   */
  await expect(
    env.DB.prepare('SELECT id FROM issue_leases WHERE id = ?').bind(expiredWithLease.leaseId).first(),
  ).resolves.not.toBeNull()
  await expect(
    env.DB.prepare('SELECT id FROM agent_sessions WHERE id = ?').bind(expiredWithLease.agentSessionId).first(),
  ).resolves.not.toBeNull()

  await expect(
    env.DB.prepare('SELECT id FROM issue_leases WHERE id = ?').bind(live.leaseId).first(),
  ).resolves.not.toBeNull()
  await expect(
    env.DB.prepare('SELECT id FROM agent_sessions WHERE id = ?').bind(live.agentSessionId).first(),
  ).resolves.not.toBeNull()
}

describe('scheduled retention purge (PROJ-869)', () => {
  test("deletes only rows older than each category's retention window", async () => {
    const fixture = await seedIssueFixture({ role: 'admin' })
    const { workspaceId, userId, issueId } = fixture

    const { expiredNotificationId, freshNotificationId } = await seedRetentionNotifications(workspaceId, userId)
    const { expiredNoLeaseId, expiredWithLease, live } = await seedRetentionSessions(workspaceId, issueId)
    const { expiredActivityId, freshActivityId } = await seedRetentionActivity(workspaceId, issueId, userId)

    await purgeExpiredRetentionData(env)

    await expect(
      env.DB.prepare('SELECT id FROM wiki_notifications WHERE id = ?').bind(expiredNotificationId).first(),
    ).resolves.toBeNull()
    await expect(
      env.DB.prepare('SELECT id FROM wiki_notifications WHERE id = ?').bind(freshNotificationId).first(),
    ).resolves.not.toBeNull()

    await expectRetainedSessions(expiredNoLeaseId, expiredWithLease, live)

    await expect(
      env.DB.prepare('SELECT id FROM activity WHERE id = ?').bind(expiredActivityId).first(),
    ).resolves.toBeNull()
    await expect(
      env.DB.prepare('SELECT id FROM activity WHERE id = ?').bind(freshActivityId).first(),
    ).resolves.not.toBeNull()
  })

  test('does not throw when there is nothing expired', async () => {
    await expect(purgeExpiredRetentionData(env)).resolves.toBeUndefined()
  })
})

/*
 * PROJ-865: the daily cron's wiki-trash purge must scale with the number of workspaces
 * that actually have expired trash, not the number of workspaces in the instance, and
 * must never risk the Workers per-invocation subrequest ceiling regardless of backlog
 * size — bounding the work per invocation via a budget + KV cursor instead.
 */

// Well past the 30-day retention
const EXPIRED_AT = currentEpochSeconds() - 40 * 24 * 60 * 60

const scenarios: [title: string, run: () => Promise<void>][] = [
  [
    '50 workspaces / 300 expired pages / 100 files: each invocation stays within 100 subrequests, and repeated invocations purge everything',
    async (): Promise<void> => {
      const creator = await seedUser(`cron-purge-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
      const workspaceIds: string[] = []
      await runIndexedInOrder(50, async (index): Promise<void> => {
        const ws = await seedWorkspace(`cron-purge-ws-${index}-${String.takeLeft(await runTestEffect(fixtureUuid), 6)}`)
        workspaceIds.push(ws.id)
      })

      const pageIds: string[] = []
      const workspaceIdByPageId = new Map<string, string>()
      await runIndexedInOrder(300, async (index): Promise<void> => {
        const workspaceId = workspaceIds[index % workspaceIds.length]
        const id = await runTestEffect(fixtureUuid)
        workspaceIdByPageId.set(id, workspaceId)
        await env.DB.prepare(
          `INSERT INTO wiki_pages
				   (id, workspace_id, project_id, slug, title, content, parent_id,
				    created_by_id, updated_by_id, created_at, updated_at, version,
				    tags, owners, is_template, deleted_at, trash_batch_id)
				 VALUES (?, ?, NULL, ?, ?, '', NULL, ?, ?, ?, ?, 0, '[]', '[]', 0, ?, ?)`,
        )
          .bind(
            id,
            workspaceId,
            `expired-page-${index}`,
            `Expired Page ${index}`,
            creator.id,
            creator.id,
            EXPIRED_AT,
            EXPIRED_AT,
            EXPIRED_AT,
            await runTestEffect(fixtureUuid),
          )
          .run()
        pageIds.push(id)
      })

      await runIndexedInOrder(100, async (index): Promise<void> => {
        // Spread across ~1/3 of the pages
        const pageId = pageIds[index * 3]
        const workspaceId = workspaceIdByPageId.get(pageId)
        assert.isString(workspaceId, `no workspace recorded for page ${pageId}`)
        assert.isNotEmpty(workspaceId)
        await env.DB.prepare(
          `INSERT INTO attachments
				   (id, workspace_id, kind, r2_key, filename, content_type, size, url,
				    linked_wiki_page_id, entity_type, entity_id, created_by_id, created_at)
				 VALUES (?, ?, 'file', ?, ?, 'text/plain', 3, NULL, NULL, 'wiki_page', ?, ?, ?)`,
        )
          .bind(
            await runTestEffect(fixtureUuid),
            workspaceId,
            `cron-purge-file-${index}`,
            `file-${index}.txt`,
            pageId,
            creator.id,
            EXPIRED_AT,
          )
          .run()
      })

      const { remainingPages } = await runBudgetedWikiPurge(300, async () => {
        const row = await env.DB.prepare(
          'SELECT COUNT(*) AS n FROM wiki_pages WHERE deleted_at IS NOT NULL AND deleted_at < ?',
        )
          .bind(currentEpochSeconds() - 30 * 24 * 60 * 60)
          .first<{ n: number }>()
        assert.exists(row)
        return row.n
      })

      expect(remainingPages).toBe(0)
      const leftoverPages = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM wiki_pages WHERE id IN (SELECT value FROM json_each(?))',
      )
        .bind(JSON.stringify(pageIds))
        .first<{ n: number }>()
      expect(leftoverPages).toMatchObject({ n: 0 })
      const leftoverAttachments = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM attachments WHERE entity_type = 'wiki_page' AND entity_id IN (SELECT value FROM json_each(?))",
      )
        .bind(JSON.stringify(pageIds))
        .first<{ n: number }>()
      expect(leftoverAttachments).toMatchObject({ n: 0 })
    },
  ],

  /*
   * PROJ-865 (must-fix): purgeExpiredWikiPages itself must bound its own per-call work —
   * previously it selected every expired page in a workspace with no LIMIT, so a single
   * workspace with a large backlog could blow the subrequest budget in ONE workspace's
   * worth of work before the outer loop's per-workspace budget check ever got a chance to
   * stop it. A single workspace with 500 expired pages must therefore stay within budget
   * on every call, and the KV cursor must keep re-visiting that SAME workspace (instead of
   * moving on) until it's fully drained, since findWorkspacesWithExpiredTrash won't be
   * re-run while the cursor still lists it.
   */
  [
    '1 workspace / 500 expired pages: every run stays within budget, repeated runs purge them all',
    async (): Promise<void> => {
      const creator = await seedUser(
        `cron-purge-one-ws-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`,
      )
      const ws = await seedWorkspace(`cron-purge-one-ws-${String.takeLeft(await runTestEffect(fixtureUuid), 6)}`)

      const pageIds: string[] = []
      await runIndexedInOrder(500, async (index): Promise<void> => {
        const id = await runTestEffect(fixtureUuid)
        await env.DB.prepare(
          `INSERT INTO wiki_pages
				   (id, workspace_id, project_id, slug, title, content, parent_id,
				    created_by_id, updated_by_id, created_at, updated_at, version,
				    tags, owners, is_template, deleted_at, trash_batch_id)
				 VALUES (?, ?, NULL, ?, ?, '', NULL, ?, ?, ?, ?, 0, '[]', '[]', 0, ?, ?)`,
        )
          .bind(
            id,
            ws.id,
            `one-ws-expired-page-${index}`,
            `One WS Expired Page ${index}`,
            creator.id,
            creator.id,
            EXPIRED_AT,
            EXPIRED_AT,
            // Stagger deleted_at so ORDER BY is deterministic
            EXPIRED_AT - index,
            await runTestEffect(fixtureUuid),
          )
          .run()
        pageIds.push(id)
      })

      const { iterations, remainingPages } = await runBudgetedWikiPurge(500, async () => {
        const row = await env.DB.prepare(
          'SELECT COUNT(*) AS n FROM wiki_pages WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?',
        )
          .bind(ws.id, currentEpochSeconds() - 30 * 24 * 60 * 60)
          .first<{ n: number }>()
        assert.exists(row)
        return row.n
      })

      expect(remainingPages).toBe(0)
      // 500 pages couldn't have drained in a single call
      expect(iterations).toBeGreaterThan(1)
      const leftover = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM wiki_pages WHERE id IN (SELECT value FROM json_each(?))',
      )
        .bind(JSON.stringify(pageIds))
        .first<{ n: number }>()
      expect(leftover).toMatchObject({ n: 0 })
    },
  ],
]
describe('scheduled wiki trash purge scaling (PROJ-865)', () => {
  test.for(scenarios)('%s', { timeout: 60_000 }, async ([, run]) => {
    expect.hasAssertions()
    await run()
  })
})

/*
 * PROJ-816 follow-up: a one-off wiki_fts dedupe, guarded by a KV flag so it runs exactly
 * once ever, removes stray FTS rows that pre-0065 worker code inserted during the deploy
 * window with an auto-assigned rowid instead of the page's search_rowid.
 */
const observeFtsDedupe = function observeFtsDedupe(): { spyEnv: typeof env; calls: MutableRef.MutableRef<number> } {
  const calls = MutableRef.make(0)
  const originalPrepare = env.DB.prepare.bind(env.DB)
  const spyEnv = {
    ...env,
    DB: new Proxy(env.DB, {
      get(target, prop, receiver): unknown {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.includes('DELETE FROM wiki_fts WHERE rowid NOT IN')) {
              MutableRef.update(calls, (count) => count + 1)
            }
            return originalPrepare(sql)
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    }),
  }

  return { spyEnv, calls }
}

describe('scheduled one-off wiki_fts dedupe (PROJ-816)', () => {
  test('removes a stray FTS row and runs the DELETE only once across repeated cron fires', async () => {
    await env.KV.delete('maint:fts-dedupe-0065')

    // A stray row: inserted with an auto rowid that no wiki_pages.search_rowid points at.
    await env.DB.prepare("INSERT INTO wiki_fts(rowid, title, content) VALUES (999999999, 'stray', 'x')").run()

    const { spyEnv, calls } = observeFtsDedupe()

    await runFtsDedupeOnce(spyEnv)
    // Second cron fire: must be a no-op, guarded by the KV flag
    await runFtsDedupeOnce(spyEnv)

    expect(MutableRef.get(calls)).toBe(1)
    await expect(env.DB.prepare('SELECT rowid FROM wiki_fts WHERE rowid = 999999999').first()).resolves.toBeNull()
    await expect(env.KV.get('maint:fts-dedupe-0065')).resolves.not.toBeNull()
  })
})
