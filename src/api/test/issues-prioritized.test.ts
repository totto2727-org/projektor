import { afterEach, assert, describe, expect, test, vi } from '@effect/vitest'
import { Effect, Iterable, Result, Schema } from 'effect'
/*
 * PROJ-859: get_prioritized_issues ranks in SQL. Parity with the previous in-memory
 * algorithm (reimplemented below as the reference) and a bounded query count.
 */

import { checkDefinitionOfReady } from '#commands/definition-of-ready.ts'
import { getPrioritizedIssues } from '#commands/issues.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedFixture, seedProject } from './helpers.ts'

const rankedIssue = Schema.Struct({
  id: Schema.String,
  _score: Schema.Finite,
  needsGrooming: Schema.optionalKey(Schema.Literal(true)),
})
const prioritizedResult = Schema.Struct({
  issues: Schema.Array(rankedIssue),
  droppedNotReady: Schema.Finite,
})
const decodePrioritizedResult = Schema.decodeUnknownResult(prioritizedResult)
const READY_BODY = 'Do the thing.\n\n## Acceptance criteria\n- [ ] it works\n\n## Scope\n`apps/api/src/x.ts`'
const NOT_READY_BODY = 'Something is off, look into it.'
const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const
const PRIORITY_SCORE: Record<string, number> = { high: 3, low: 1, medium: 2, none: 0, urgent: 4 }

const seedStatus = (index: number): string => {
  if (index % 7 === 0) {
    return 'done'
  }
  return index % 5 === 0 ? 'backlog' : 'todo'
}
const seedWorkspaceWithIssues = async function seedWorkspaceWithIssues(
  issueCount: number,
): Promise<{ ctx: ServiceCtx }> {
  const { workspace, user } = await seedFixture({ role: 'owner' })
  const project = await seedProject(workspace.id)
  const now = currentEpochSeconds()
  const ids = await runTestEffect(Effect.replicateEffect(fixtureUuid, issueCount))
  const stmts: D1PreparedStatement[] = []
  Iterable.forEach(Iterable.take(Iterable.range(0), issueCount), (index): void => {
    const id = ids[index]
    // A deterministic spread: every 7th closed, every 5th in backlog, ~60% ready.
    const status = seedStatus(index)
    stmts.push(
      env.DB.prepare(
        `INSERT INTO issues (id, workspace_id, project_id, number, title, body, status, priority,
				   labels, created_by_id, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`,
      ).bind(
        id,
        workspace.id,
        project.id,
        index + 1,
        `Issue ${index}`,
        index % 5 < 3 ? READY_BODY : NOT_READY_BODY,
        status,
        PRIORITIES[(index * 3) % 5],
        user.id,
        now,
        now,
      ),
    )
  })
  // Links: issue j points at issue (j*7 mod n) for the first third — uneven in-degrees.
  const linkIds = await runTestEffect(Effect.replicateEffect(fixtureUuid, Math.floor(issueCount / 3)))
  Iterable.forEach(ids.slice(0, Math.floor(issueCount / 3)), (id, index): void => {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO issue_links (id, workspace_id, source_issue_id, target_issue_id, type, created_by_id, created_at)
				 VALUES (?, ?, ?, ?, 'blocks', ?, ?)`,
      ).bind(linkIds[index], workspace.id, id, ids[(index * 7) % issueCount], user.id, now),
    )
  })
  // Story points on every 4th issue.
  const fieldId = await runTestEffect(fixtureUuid)
  stmts.push(
    env.DB.prepare(
      `INSERT INTO custom_field_definitions (id, workspace_id, project_id, key, label, type, created_at)
			 VALUES (?, ?, NULL, 'story_points', 'Story points', 'number', ?)`,
    ).bind(fieldId, workspace.id, now),
  )
  Iterable.forEach(ids, (id, index): void => {
    if (index % 4 === 0) {
      stmts.push(
        env.DB.prepare('INSERT INTO custom_field_values (issue_id, field_id, value) VALUES (?, ?, ?)').bind(
          id,
          fieldId,
          String((index % 8) + 1),
        ),
      )
    }
  })
  await runInOrder(Iterable.chunksOf(stmts, 90), async (batch): Promise<void> => {
    await env.DB.batch(batch)
  })

  const ctx: ServiceCtx = {
    db: env.DB,
    kv: env.KV,
    r2: env.R2,
    workspaceId: workspace.id,
    userId: user.id,
    role: 'owner',
  }
  return { ctx }
}

/*
 * The pre-PROJ-859 algorithm: load every open issue, score in memory, stable-sort,
 * then apply the definition-of-ready gate. Ties resolve in insertion (rowid) order.
 */
const reference = async function reference(
  ctx: ServiceCtx,
  includeBacklog: boolean,
): Promise<{ id: string; score: number; ready: boolean }[]> {
  const { results: open } = await env.DB.prepare(
    `SELECT id, priority, body, rowid AS rid FROM issues
		 WHERE workspace_id = ? AND status NOT IN ('done', 'cancelled') ${includeBacklog ? '' : "AND status != 'backlog'"}
		 ORDER BY rowid`,
  )
    .bind(ctx.workspaceId)
    .all<{ id: string; priority: string; body: string }>()
  const { results: links } = await env.DB.prepare('SELECT target_issue_id FROM issue_links WHERE workspace_id = ?')
    .bind(ctx.workspaceId)
    .all<{ target_issue_id: string }>()
  const { results: sps } = await env.DB.prepare(
    `SELECT v.issue_id, CAST(v.value AS REAL) AS sp FROM custom_field_values v
		 JOIN custom_field_definitions d ON d.id = v.field_id WHERE d.workspace_id = ?`,
  )
    .bind(ctx.workspaceId)
    .all<{ issue_id: string; sp: number }>()

  const openIds = new Set(open.map((issue) => issue.id))
  const inDegree = new Map<string, number>()
  Iterable.forEach(links, (link) => {
    if (openIds.has(link.target_issue_id)) {
      inDegree.set(link.target_issue_id, (inDegree.get(link.target_issue_id) ?? 0) + 1)
    }
  })
  const storyPoints = new Map<string, number>()
  Iterable.forEach(sps, (storyPointRow) => {
    if (storyPointRow.sp > 0) {
      storyPoints.set(storyPointRow.issue_id, storyPointRow.sp)
    }
  })
  const maxIn = Math.max(...open.map((issue) => inDegree.get(issue.id) ?? 0), 1)

  return open
    .map((issue) => {
      const score =
        0.4 * ((inDegree.get(issue.id) ?? 0) / maxIn) +
        0.4 * ((PRIORITY_SCORE[issue.priority] ?? 0) / 4) +
        0.2 * (1 / (storyPoints.get(issue.id) ?? 1))
      return { id: issue.id, score, ready: checkDefinitionOfReady(issue.body).ready }
    })
    .toSorted((left, right) => right.score - left.score)
}

describe('covers PROJ-859: prioritization parity with the in-memory algorithm', () => {
  test.each([
    { includeNotReady: false, includeBacklog: true, allowedReadiness: new Set([true]) },
    { includeNotReady: true, includeBacklog: true, allowedReadiness: new Set([true, false]) },
    { includeNotReady: false, includeBacklog: false, allowedReadiness: new Set([true]) },
  ])('matches for 220 issues (%o)', async ({ allowedReadiness, ...opts }) => {
    expect.hasAssertions()

    const { ctx } = await seedWorkspaceWithIssues(220)
    const expected = await reference(ctx, opts.includeBacklog)
    const limit = 25

    const raw = await runTestEffect(getPrioritizedIssues(ctx, { limit, ...opts }))
    const got = Result.getOrThrow(decodePrioritizedResult(raw))

    const wanted = expected.filter(({ ready }) => allowedReadiness.has(ready))

    expect(got.issues.map((issue) => issue.id)).toStrictEqual(
      wanted.slice(0, limit).map((expectedIssue) => expectedIssue.id),
    )

    got.issues.forEach(({ _score: score, needsGrooming }, index) => {
      expect(score).toBeCloseTo(wanted[index].score, 10)
      expect(needsGrooming === true).toBe(!wanted[index].ready)
    })

    expect(got.droppedNotReady).toBe(expected.length - wanted.length)
  })
})

describe('covers PROJ-859: bounded query count', () => {
  afterEach(() => vi.restoreAllMocks())

  test('limit=10 over 1,000 open issues takes <= 10 D1 queries once rows are healed', async () => {
    const { ctx } = await seedWorkspaceWithIssues(1000)
    // The first call heals dor_* in batches
    await runTestEffect(getPrioritizedIssues(ctx, { limit: 10 }))

    const stored = await env.DB.prepare('SELECT COUNT(*) AS n FROM issues WHERE workspace_id = ? AND dor_ready IS NULL')
      .bind(ctx.workspaceId)
      .first<{ n: number }>()

    expect(stored?.n).toBe(0)

    const prepares = vi.spyOn(env.DB, 'prepare')
    const res = (await runTestEffect(getPrioritizedIssues(ctx, { limit: 10 }))) as { issues: unknown[] }

    expect(res.issues).toHaveLength(10)
    expect(prepares.mock.calls.length).toBeLessThanOrEqual(10)
  })

  test('an issue body update keeps dor_ready current', async () => {
    const { ctx } = await seedWorkspaceWithIssues(6)
    await runTestEffect(getPrioritizedIssues(ctx, { limit: 10 }))
    const row = await env.DB.prepare('SELECT id FROM issues WHERE workspace_id = ? AND dor_ready = 0 LIMIT 1')
      .bind(ctx.workspaceId)
      .first<{ id: string }>()
    assert.isNotNull(row)
    const { updateIssue } = await import('#commands/issues.ts')
    await runTestEffect(updateIssue(ctx, row.id, { body: READY_BODY }))
    const after = await env.DB.prepare('SELECT dor_ready, dor_missing FROM issues WHERE id = ?')
      .bind(row.id)
      .first<{ dor_ready: number; dor_missing: string }>()

    expect(after).toStrictEqual({ dor_missing: '[]', dor_ready: 1 })
  })
})

/*
 * PROJ-920: the MCP argument validator lets through the string forms the services coerce
 * ("false", "5"), so get_prioritized_issues must read them the same way — not treat the
 * string "false" as true.
 */
describe('covers PROJ-920: string flags and limit are coerced like BooleanQueryParam / z.coerce', () => {
  test('includeBacklog: "false" and limit: "3" behave like false and 3', async () => {
    const { ctx } = await seedWorkspaceWithIssues(40)
    const asBool = (await runTestEffect(
      getPrioritizedIssues(ctx, {
        limit: 3,
        includeBacklog: false,
        includeNotReady: true,
      }),
    )) as { issues: { id: string }[] }
    const asString = (await runTestEffect(
      getPrioritizedIssues(ctx, {
        limit: '3',
        includeBacklog: 'false',
        includeNotReady: '1',
      }),
    )) as { issues: { id: string }[] }

    expect(asString.issues.map((issue) => issue.id)).toStrictEqual(asBool.issues.map((issue) => issue.id))
    expect(asString.issues).toHaveLength(3)
  })
})
