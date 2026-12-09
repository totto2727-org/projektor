import { assert, afterEach, describe, expect, test, vi } from '@effect/vitest'
import { Array, Iterable, Predicate } from 'effect'
import type { Effect } from 'effect'

import { bulkConvertToIssue, convertFeedbackToIssue } from '#commands/feedback.ts'
import { createIssue } from '#commands/issues.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []

const serialFeedbackDatabase = (
  database: ReturnType<typeof createTestDatabase>,
  concurrentBatches: number,
): { db: D1Database; binds: number[] } => {
  const queue: { arrivals: number; tail: Promise<unknown> } = { arrivals: 0, tail: Promise.resolve() }
  const arrivalsAtRelease = Promise.withResolvers<number>()
  const binds: number[] = []
  const db = new Proxy(database.db, {
    get(target, key): unknown {
      if (key === 'prepare') {
        return (query: string) => {
          const statement = target.prepare(query)
          return new Proxy(statement, {
            get(prepared, property): unknown {
              if (property === 'bind') {
                return (...values: unknown[]) => {
                  binds.push(values.length)
                  if (values.length > 100) {
                    assert.fail('D1 bind budget exceeded')
                  }
                  return prepared.bind(...values)
                }
              }
              return Reflect.get(prepared, property)
            },
          })
        }
      }
      if (key !== 'batch') {
        return Reflect.get(target, key)
      }
      return async (statements: D1PreparedStatement[]) => {
        queue.arrivals += 1
        if (queue.arrivals >= concurrentBatches) {
          arrivalsAtRelease.resolve(queue.arrivals)
        }
        await arrivalsAtRelease.promise
        // D1 serializes atomic batches. Both callers must reach the write boundary before either runs.
        const runBatch = async (): Promise<D1Result[]> => {
          await queue.tail
          database.sqlite.exec('BEGIN')
          try {
            const results = Array.isArrayEmpty(statements)
              ? []
              : await globalThis.Array.fromAsync(statements.values().map(async (statement) => statement.all()))
            database.sqlite.exec('COMMIT')
            return results
          } catch (error) {
            database.sqlite.exec('ROLLBACK')
            throw error
          }
        }
        const pending = runBatch()
        queue.tail = Promise.allSettled([pending])
        return pending
      }
    },
  })
  return { db, binds }
}

const fixture = function fixture(concurrentBatches = 1): ReturnType<typeof createTestDatabase> & {
  ctx: ServiceCtx
  seed: (id: string) => void
  count: (table: string) => number
  fetch: () => Promise<Response>
  binds: number[]
} {
  const database = createTestDatabase()
  databases.push(database)
  // The migrated node fixture omits FTS5. This mirror verifies row consistency, not FTS matching.
  database.sqlite.exec(`CREATE TABLE issues_fts (issue_id TEXT,workspace_id TEXT,title TEXT,body TEXT);
    INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.test','User',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('w','Workspace','workspace',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w','u','owner',1);
    INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at) VALUES ('p','w','Project','PROJ',1,1);
    INSERT INTO feedback_sources (id,token_hash,workspace_id,project_id,name,created_by,created_at)
      VALUES ('s','hash','w','p','Source','u',1);`)
  const { db, binds } = serialFeedbackDatabase(database, concurrentBatches)
  const fetch = vi.fn<() => Promise<Response>>().mockResolvedValue(new Response())
  const namespace = {
    idFromName: vi.fn<DurableObjectNamespace['idFromName']>(),
    get: () => ({ fetch }),
  }
  const ctx: ServiceCtx = {
    db,
    kv: inMemoryKV(),
    r2: inMemoryR2(),
    workspaceId: 'w',
    userId: 'u',
    role: 'owner',
    workspaceHub: namespace as unknown as DurableObjectNamespace,
  }
  const seed = (id: string): void => {
    database.sqlite
      .prepare(`INSERT INTO feedback
    (id,source_id,workspace_id,project_id,body,created_at) VALUES (?,'s','w','p','Feedback body',1)`)
      .run(id)
  }
  const count = (table: string): number => {
    const total = database.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n
    assert.ok(Predicate.isNumber(total))
    return total
  }
  return { ...database, ctx, seed, count, fetch, binds }
}

const singleFeedbackFixture = (concurrentBatches = 1): ReturnType<typeof fixture> => {
  const testFixture = fixture(concurrentBatches)
  testFixture.seed('f')
  return testFixture
}

const convertOne = async (ctx: ServiceCtx): Promise<Effect.Success<ReturnType<typeof convertFeedbackToIssue>>> =>
  runTestEffect(convertFeedbackToIssue(ctx, { feedbackId: 'f' }))
const convertMany = async (
  ctx: ServiceCtx,
  feedbackIds: string[],
): Promise<Effect.Success<ReturnType<typeof bulkConvertToIssue>>> =>
  runTestEffect(bulkConvertToIssue(ctx, { projectId: 'p', feedbackIds }))

describe('feedback conversion transaction', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('permits exactly one concurrent single conversion without orphan issues, mirrors, activity or events', async () => {
    expect.hasAssertions()

    const testFixture = singleFeedbackFixture(2)
    const results = await Promise.allSettled([convertOne(testFixture.ctx), convertOne(testFixture.ctx)])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { kind: 'conflict' } })

    Iterable.forEach(['issues', 'issues_fts', 'activity'], (table) => {
      expect(testFixture.count(table)).toBe(1)
    })

    expect(testFixture.fetch).toHaveBeenCalledOnce()

    const issue = testFixture.sqlite.prepare('SELECT id,number FROM issues').get()

    expect(issue?.number).toBe(1)
    expect(testFixture.sqlite.prepare('SELECT linked_issue_id,status FROM feedback').get()).toMatchObject({
      linked_issue_id: issue?.id,
      status: 'actioned',
    })
  })

  test('does not partially convert an overlapping bulk selection when another conversion wins', async () => {
    const testFixture = fixture(2)
    Iterable.forEach(['a', 'b', 'c'], (id) => {
      testFixture.seed(id)
    })
    const results = await Promise.allSettled([
      convertMany(testFixture.ctx, ['a', 'b']),
      convertMany(testFixture.ctx, ['b', 'c']),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { kind: 'conflict' } })
    expect(testFixture.count('issues')).toBe(1)
    expect(
      testFixture.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback WHERE linked_issue_id IS NOT NULL').get()?.n,
    ).toBe(2)
    expect({ indexed: testFixture.count('issues_fts'), activity: testFixture.count('activity') }).toStrictEqual({
      indexed: 1,
      activity: 1,
    })
  })
})

describe('feedback conversion transaction (continued)', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('rolls back issue number, FTS and activity when linking fails, then retries cleanly', async () => {
    expect.hasAssertions()

    const testFixture = singleFeedbackFixture()
    testFixture.sqlite.exec(`CREATE TRIGGER fail_link BEFORE UPDATE OF linked_issue_id ON feedback
      BEGIN SELECT RAISE(ABORT,'link failure'); END;`)

    await expect(convertOne(testFixture.ctx)).rejects.toThrow('link failure')

    Iterable.forEach(['issues', 'issues_fts', 'activity'], (table) => {
      expect(testFixture.count(table)).toBe(0)
    })

    expect(testFixture.fetch).not.toHaveBeenCalled()
    expect(testFixture.sqlite.prepare('SELECT linked_issue_id,status FROM feedback').get()).toMatchObject({
      // oxlint-disable-next-line unicorn/no-null -- The rolled-back feedback row must retain its SQL NULL issue link.
      linked_issue_id: null,
      status: 'new',
    })

    testFixture.sqlite.exec('DROP TRIGGER fail_link')

    await expect(convertOne(testFixture.ctx)).resolves.toMatchObject({ number: 1 })
  })

  test('converts the 500-ID maximum without crossing the D1 bind cap', async () => {
    const testFixture = fixture()
    const ids = globalThis.Array.from({ length: 500 }, (_value, index) => `f${index}`)
    Iterable.forEach(ids, (id) => {
      testFixture.seed(id)
    })

    await expect(convertMany(testFixture.ctx, ids)).resolves.toMatchObject({
      convertedCount: 500,
      number: 1,
    })
    expect(
      testFixture.sqlite.prepare('SELECT COUNT(*) AS n FROM feedback WHERE linked_issue_id IS NOT NULL').get()?.n,
    ).toBe(500)
    expect(Math.max(...testFixture.binds)).toBeLessThanOrEqual(100)
  })

  test('preserves ordinary issue creation and sequential number allocation', async () => {
    const testFixture = fixture()

    await expect(
      runTestEffect(createIssue(testFixture.ctx, { projectId: 'p', title: 'Normal' })),
    ).resolves.toMatchObject({
      number: 1,
    })
    await expect(
      runTestEffect(createIssue(testFixture.ctx, { projectId: 'p', title: 'Normal two' })),
    ).resolves.toMatchObject({
      number: 2,
    })
    expect(testFixture.count('issues_fts')).toBe(2)
    expect(testFixture.count('activity')).toBe(2)
  })
})
