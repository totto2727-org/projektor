import { describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedIssueFixture, seedTaskStatus, seedTaskType } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'

const fixture = async (): ReturnType<typeof seedIssueFixture> => seedIssueFixture({ role: 'owner' })
type Fixture = Awaited<ReturnType<typeof fixture>>

const internalError = 500
const write = async (
  scenario: Fixture,
  path: string,
  req: { method: 'POST' | 'PATCH'; input: object },
): Promise<void> => {
  const response = await fetchNativeApi(
    `http://localhost/api/${path}`,
    requestOptionsWithBody(req.method, authHeaders(scenario.token, scenario.slug), JSON.stringify(req.input)),
  )
  expect(response.status).toBe(internalError)
  const text = await response.text()
  expect(text).not.toContain('taxonomy fixture failure')
  expect(text).not.toContain('SQLITE')
}

const afterFault = async (sql: string, run: () => Promise<void>): Promise<void> => {
  await env.DB.prepare(
    `CREATE TRIGGER taxonomy_fault ${sql} BEGIN SELECT RAISE(ABORT,'taxonomy fixture failure'); END`,
  ).run()
  try {
    await run()
  } finally {
    await env.DB.prepare('DROP TRIGGER taxonomy_fault').run()
  }
}

const catalogs = [
  { table: 'task_statuses', path: 'task-statuses', payload: { category: 'todo' }, seed: seedTaskStatus },
  { table: 'task_types', path: 'task-types', payload: {}, seed: seedTaskType },
] as const

const reviewFixture = async (scenario: Fixture): Promise<string> => {
  const row = await seedTaskStatus(scenario.workspaceId, { key: 'current', category: 'in_progress' })
  await seedTaskStatus(scenario.workspaceId, { key: 'original', isDefault: true })
  await env.DB.prepare("UPDATE issues SET status_id=?, status_category='in_progress' WHERE id=?")
    .bind(row.id, scenario.issueId)
    .run()
  await env.DB.prepare(
    "INSERT INTO attachments(id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at,review_status) VALUES ('taxonomy-review',?,'url','','Design','',0,'https://example.invalid/','issue',?,?,1,'fixing')",
  )
    .bind(scenario.workspaceId, scenario.issueId, scenario.userId)
    .run()
  return row.id
}

describe('catalog write durability', () => {
  test.for(catalogs)(
    'failed default insert into $table leaves no default; failed promotion instead rolls back',
    async ({ table, path, seed, payload }) => {
      const scenario = await fixture()
      const original = await seed(scenario.workspaceId, { key: 'original', isDefault: true })
      const ordinary = await seed(scenario.workspaceId, { key: 'ordinary' })
      const rows = async (): Promise<unknown> => {
        const { results } = await env.DB.prepare(
          `SELECT key,is_default FROM ${table} WHERE workspace_id=? ORDER BY key`,
        )
          .bind(scenario.workspaceId)
          .all()
        return results
      }
      const intact = [
        { key: 'ordinary', is_default: 0 },
        { key: 'original', is_default: 1 },
      ]
      await afterFault(`BEFORE UPDATE ON ${table} WHEN NEW.key='ordinary' AND NEW.is_default=1`, async () =>
        write(scenario, `${path}/${ordinary.id}`, { method: 'PATCH', input: { isDefault: true } }),
      )
      await expect(rows()).resolves.toStrictEqual(intact)
      await afterFault(`BEFORE INSERT ON ${table} WHEN NEW.key='fail_insert'`, async () =>
        write(scenario, path, {
          method: 'POST',
          input: {
            key: 'fail_insert',
            name: 'Fail insert',
            isDefault: true,
            ...payload,
          },
        }),
      )
      await expect(rows()).resolves.toStrictEqual([
        { key: 'ordinary', is_default: 0 },
        { key: 'original', is_default: 0 },
      ])
      await expect(
        env.DB.prepare(`SELECT id FROM ${table} WHERE workspace_id=? AND key='original'`)
          .bind(scenario.workspaceId)
          .first('id'),
      ).resolves.toBe(original.id)
    },
  )

  test('failure in the last review update rolls back promotion, status edit and denormalized issue category', async () => {
    const scenario = await fixture()
    const current = await reviewFixture(scenario)
    const before = async (): Promise<unknown> => {
      const [rows, issue, review] = await Promise.all([
        env.DB.prepare('SELECT key,is_default,category FROM task_statuses WHERE workspace_id=? ORDER BY key')
          .bind(scenario.workspaceId)
          .all(),
        env.DB.prepare('SELECT status_category FROM issues WHERE id=?').bind(scenario.issueId).first('status_category'),
        env.DB.prepare("SELECT review_status FROM attachments WHERE id='taxonomy-review'").first('review_status'),
      ])
      return [rows.results, issue, review]
    }
    const snapshot = await before()
    expect(snapshot).toStrictEqual([
      [
        { key: 'current', is_default: 0, category: 'in_progress' },
        { key: 'original', is_default: 1, category: 'todo' },
      ],
      'in_progress',
      'fixing',
    ])
    await afterFault("BEFORE UPDATE OF review_status ON attachments WHEN NEW.id='taxonomy-review'", async () =>
      write(scenario, `task-statuses/${current}`, { method: 'PATCH', input: { isDefault: true, category: 'done' } }),
    )
    await expect(before()).resolves.toStrictEqual(snapshot)
  })
})
