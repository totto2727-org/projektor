import { eq } from 'drizzle-orm'
import { Iterable, Effect } from 'effect'
import { onTestFinished, describe, expect, test, vi } from 'vite-plus/test'

import { schema } from '#db'
import { readMigration } from '#db/test/helpers.ts'
import type { MigratedDatabase } from '#db/test/helpers.ts'
import { listComments } from '#services/comments.ts'
import { batchLoadCustomFields, listCustomFieldDefs } from '#services/custom-fields.ts'
import { listLinksForIssue } from '#services/issue-links.ts'
import * as issues from '#services/issues.ts'
import { listTaskStatuses } from '#services/task-statuses.ts'
import { listTaskTypes } from '#services/task-types.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { createTestDatabase } from '@/test/database.ts'

const seedDatabase = async function seedDatabase(): Promise<{ sqlite: MigratedDatabase; db: D1Database }> {
  const { sqlite, db, close } = createTestDatabase()
  onTestFinished(close)
  const prepare = db.prepare.bind(db)
  db.prepare = (sql) => {
    const statement = prepare(sql)
    const bind = statement.bind.bind(statement)
    statement.bind = (...values) => {
      if (values.length > 100) {
        throw new DOMException('D1 bound parameter limit exceeded', 'QuotaExceededError')
      }
      return bind(...values)
    }
    return statement
  }
  // The general DB fixture skips FTS. These query regressions exercise the canonical FTS migration.
  sqlite.exec(await readMigration('0007_issue_fts.sql'))
  sqlite.exec(`
      INSERT INTO workspaces(id,name,slug,created_at) VALUES ('wa','A','a',1),('wb','B','b',1);
      INSERT INTO users(id,email,name,created_at) VALUES ('u','u@example.com','User',1);
      INSERT INTO projects(id,workspace_id,name,key,created_at,updated_at) VALUES ('pa','wa','Project A','A',1,1),('pb','wb','Project B','A',1,1),('hidden','wa','Hidden','H',1,1);
      INSERT INTO issues(id,workspace_id,project_id,number,title,body,status,priority,assignee_id,labels,created_by_id,created_at,updated_at) VALUES
        ('i1','wa','pa',1,'Needle one','Body','todo','high','u','["x"]','u',100,101),
        ('i2','wa','pa',2,'Needle two','','done','none',NULL,'[]','u',100,101),
        ('i3','wa','hidden',1,'Hidden','','todo','none',NULL,'[]','u',100,101),
        ('other','wb','pb',1,'Other tenant','','todo','none',NULL,'[]','u',100,101);
      UPDATE issues SET parent_id='i1' WHERE id='i2';
      INSERT INTO custom_field_definitions(id,workspace_id,key,label,type,options,created_at) VALUES ('f','wa','size','Size','number',NULL,1),('fb','wb','size','Other','number',NULL,1);
      INSERT INTO custom_field_values(issue_id,field_id,value) VALUES ('i1','f','10'),('other','fb','20');
      INSERT INTO issue_comments(id,issue_id,author_id,body,created_at,updated_at) VALUES ('c','i1','u','Comment',1,2);
      INSERT INTO issue_links(id,workspace_id,source_issue_id,target_issue_id,type,created_by_id,created_at) VALUES ('l','wa','i1','i2','blocks','u',1);
      INSERT INTO issues_fts(issue_id,workspace_id,title,body) VALUES ('i1','wa','Needle one','Body'),('other','wb','Needle other','Body');
    `)
  return { sqlite, db }
}

describe('issue and related pure data queries', () => {
  test('preserves exact detail selector keys, raw labels and absent assignee_name', async () => {
    const { db } = await seedDatabase()
    const row = await runTestEffect(issues.getIssue(db, 'wa', { ref: 'A-01' }))
    expect(row).toStrictEqual({
      assignee_id: 'u',
      // oxlint-disable-next-line unicorn/no-null -- The fixture predates explicit author classification.
      author_kind: null,
      body: 'Body',
      // oxlint-disable-next-line unicorn/no-null -- This open issue has no completion timestamp.
      completed_at: null,
      created_at: 100,
      created_by_id: 'u',
      id: 'i1',
      labels: '["x"]',
      needs_audit: false,
      number: 1,
      // oxlint-disable-next-line unicorn/no-null -- The root record has no parent.
      parent_id: null,
      priority: 'high',
      project_id: 'pa',
      project_key: 'A',
      project_name: 'Project A',
      // oxlint-disable-next-line unicorn/no-null -- The issue has no assigned sprint.
      sprint_id: null,
      status: 'todo',
      // oxlint-disable-next-line unicorn/no-null -- The issue has no matching status definition to supply a category.
      status_category: null,
      // oxlint-disable-next-line unicorn/no-null -- This legacy issue has a status key but no status ID.
      status_id: null,
      // oxlint-disable-next-line unicorn/no-null -- The status join yields SQL NULL for its missing definition.
      status_key: null,
      // oxlint-disable-next-line unicorn/no-null -- The missing status definition has no display name.
      status_name: null,
      title: 'Needle one',
      // oxlint-disable-next-line unicorn/no-null -- No issue type was assigned.
      type_id: null,
      // oxlint-disable-next-line unicorn/no-null -- The optional issue type join has no matching key.
      type_key: null,
      // oxlint-disable-next-line unicorn/no-null -- The optional issue type join has no matching name.
      type_name: null,
      updated_at: 101,
      workspace_id: 'wa',
    })
    await expect(runTestEffect(issues.getIssue(db, 'wa', { id: 'other' }))).resolves.toBeUndefined()
    await expect(runTestEffect(issues.findIssueIdByRef(db, 'wb', 'A-1'))).resolves.toBe('other')
  })

  test('preserves pagination tie-break, cursor total null, body omission and optional rollups', async () => {
    const { db } = await seedDatabase()
    const visibility = eq(schema.issues.projectId, 'pa')
    const page = await runTestEffect(issues.listIssues(db, 'wa', { limit: 1, includeRollups: true, visibility }))
    expect(page.total).toBe(2)
    expect(page.items[0].id).toBe('i2')
    expect(page.items[0]).not.toHaveProperty('body')
    expect(page.items[0].assignee_name).toBeNull()
    expect(page.items[0].rollup).toStrictEqual({ byStatus: {}, done: 0, remaining: 0, total: 0 })
  })

  test('projects body and custom fields on the next page and skips its total', async () => {
    const { db } = await seedDatabase()
    const visibility = eq(schema.issues.projectId, 'pa')
    const next = await runTestEffect(
      issues.listIssues(db, 'wa', { limit: 1, cursor: { createdAt: 100, id: 'i2' }, includeBody: true, visibility }),
    )
    expect(next.total).toBeNull()
    expect(next.nextCursor).toBeNull()
    expect(next.items[0]).toMatchObject({
      assignee_name: 'User',
      body: 'Body',
      customFields: [{ key: 'size', label: 'Size', type: 'number', value: '10' }],
      id: 'i1',
    })
    expect(next.items[0]).not.toHaveProperty('rollup')
  })

  test('uses the timestamp cutoff for a cursor without an issue ID', async () => {
    const { db } = await seedDatabase()
    const bare = await runTestEffect(issues.listIssues(db, 'wa', { limit: 30, cursor: { createdAt: 100 } }))
    expect(bare.items).toStrictEqual([])
  })
})

describe('issue filters, references and associations', () => {
  test('applies shared association, status, numeric field and date predicates', async () => {
    const { db } = await seedDatabase()
    const page = await runTestEffect(
      issues.listIssues(db, 'wa', {
        limit: 30,
        status: 'todo',
        priority: 'high',
        assignee: 'u',
        noParent: true,
        updatedAfter: 100,
        customField: { id: 'f', op: 'gte', value: '5' },
      }),
    )
    expect(page.items.map((item) => item.id)).toStrictEqual(['i1'])
    await expect(runTestEffect(issues.findIssueCustomField(db, 'wa', 'size'))).resolves.toStrictEqual({
      id: 'f',
      type: 'number',
    })
    await expect(runTestEffect(issues.findIssueCustomField(db, 'wa', 'missing'))).resolves.toBeUndefined()
    await expect(runTestEffect(issues.getIssueExtras(db, 'wa', 'i1'))).resolves.toStrictEqual({
      customFields: [{ key: 'size', label: 'Size', type: 'number', value: '10' }],
      rollup: { byStatus: { done: 1 }, done: 1, remaining: 0, total: 1 },
    })
  })

  test('preserves batch ordering, canonical padded refs, dedup and missing literals', async () => {
    const { db } = await seedDatabase()
    const page = await runTestEffect(
      issues.getIssuesBatch(db, 'wa', {
        refs: ['A-02', 'A-999', 'H-1'],
        ids: ['i1', 'i2', 'other'],
        visibility: eq(schema.issues.projectId, 'pa'),
      }),
    )
    expect(page.items.map((item) => item.id)).toStrictEqual(['i2', 'i1'])
    expect(page.missing).toStrictEqual(['A-999', 'H-1', 'other'])
    expect(page.items[0]).not.toHaveProperty('assignee_name')
  })

  test('preserves comments keys, link direction and empty workspace-scoped reads', async () => {
    const { db } = await seedDatabase()
    await expect(runTestEffect(listComments(db, 'wa', 'i1'))).resolves.toStrictEqual([
      {
        author_email: 'u@example.com',
        author_id: 'u',
        author_name: 'User',
        body: 'Comment',
        created_at: 1,
        id: 'c',
        updated_at: 2,
      },
    ])
    await expect(runTestEffect(listComments(db, 'wb', 'i1'))).resolves.toStrictEqual([])
    await expect(runTestEffect(listLinksForIssue({ db, workspaceId: 'wa' }, 'i2'))).resolves.toStrictEqual([
      {
        createdAt: 1,
        createdById: 'u',
        id: 'l',
        linkedIssueId: 'i1',
        linkedIssueNumber: 1,
        linkedIssueProjectKey: 'A',
        linkedIssueStatusCategory: '',
        linkedIssueTitle: 'Needle one',
        type: 'blocked_by',
      },
    ])
    await expect(runTestEffect(listLinksForIssue({ db, workspaceId: 'wb' }, 'i2'))).resolves.toStrictEqual([])
    await expect(runTestEffect(batchLoadCustomFields(db, 'wa', ['other']))).resolves.toStrictEqual({})
  })
})

describe('issue search and taxonomy projections', () => {
  test('returns the existing search keys and sanitizes FTS operators literally', async () => {
    const { db } = await seedDatabase()
    const rows = await runTestEffect(
      issues.searchIssues(db, 'wa', {
        query: 'needle',
        limit: 20,
        visibility: { sql: 'i.project_id = ?', params: ['pa'] },
      }),
    )
    const columnValues = rows.map((row) => Object.fromEntries(Object.entries(row)))
    expect(columnValues).toStrictEqual([
      {
        id: 'i1',
        number: 1,
        priority: 'high',
        project_id: 'pa',
        project_key: 'A',
        project_name: 'Project A',
        status: 'todo',
        title: 'Needle one',
      },
    ])
    await expect(
      runTestEffect(issues.searchIssues(db, 'wa', { query: 'needle OR', limit: 20 })),
    ).resolves.toStrictEqual([])
    await expect(runTestEffect(issues.searchIssues(db, 'wa', { query: '***', limit: 20 }))).resolves.toStrictEqual([])
  })

  test('retains taxonomy aliases and definition option decoding', async () => {
    const { sqlite, db } = await seedDatabase()
    sqlite.exec(`INSERT INTO task_types(id,workspace_id,key,name,position,is_default) VALUES ('t','wa','bug','Bug',0,1);
    INSERT INTO task_statuses(id,workspace_id,key,name,category,position,is_default,is_review_step) VALUES ('s','wa','review','Review','in_progress',0,1,1);
    INSERT INTO custom_field_definitions(id,workspace_id,key,label,type,options,created_at) VALUES ('choice','wa','choice','Choice','select','["A","B"]',2);`)
    await expect(runTestEffect(listTaskTypes(db, 'wa'))).resolves.toStrictEqual([
      {
        // oxlint-disable-next-line unicorn/no-null -- The taxonomy row has no configured display color.
        color: null,
        // oxlint-disable-next-line unicorn/no-null -- No icon is configured for this taxonomy entry.
        icon: null,
        id: 't',
        is_default: 1,
        key: 'bug',
        name: 'Bug',
        position: 0,
        workspace_id: 'wa',
      },
    ])
    await expect(runTestEffect(listTaskStatuses(db, 'wa'))).resolves.toStrictEqual([
      {
        category: 'in_progress',
        // oxlint-disable-next-line unicorn/no-null -- The taxonomy row has no configured display color.
        color: null,
        id: 's',
        is_default: 1,
        is_review_step: 1,
        key: 'review',
        name: 'Review',
        position: 0,
        workspace_id: 'wa',
      },
    ])
    const fields = await runTestEffect(listCustomFieldDefs(db, 'wa'))
    expect(fields.find((field) => field.key === 'choice')?.options).toStrictEqual(['A', 'B'])
    expect(fields.map((field) => field.workspaceId)).toStrictEqual(['wa', 'wa'])
  })
})

describe('issue query limits and failure handling', () => {
  test("reads grouped fields, rollups and linked metadata below D1's bind cap", async () => {
    const { sqlite, db } = await seedDatabase()
    const ids = Array.from({ length: 195 }, (_value, index) => `missing-${index}`)
    const inputs = [...ids, 'i1']
    const batches = vi.spyOn(db, 'batch')
    const fields = await runTestEffect(batchLoadCustomFields(db, 'wa', inputs))
    expect({
      calls: batches.mock.calls.map(([statements]) => statements.length),
      values: fields.i1.map((field) => field.value),
    }).toStrictEqual({ calls: [3], values: ['10'] })
    const prepares = vi.spyOn(db, 'prepare')
    const rollups = await runTestEffect(issues.getChildRollups(db, 'wa', inputs))
    expect({
      reads: prepares.mock.calls.length,
      keys: Object.keys(rollups).length,
      total: rollups.i1.total,
    }).toStrictEqual({ reads: 1, keys: 196, total: 1 })
    prepares.mockClear()
    const issueInsert = sqlite.prepare(
      "INSERT INTO issues(id,workspace_id,project_id,number,title,body,status,priority,labels,created_by_id,created_at,updated_at) VALUES (?, 'wa', 'pa', ?, 'Linked', '', 'todo', 'none', '[]', 'u', 1, 1)",
    )
    const linkInsert = sqlite.prepare(
      "INSERT INTO issue_links(id,workspace_id,source_issue_id,target_issue_id,type,created_by_id,created_at) VALUES (?, 'wa', 'i1', ?, 'relates_to', 'u', 1)",
    )
    Iterable.forEach(ids.entries(), ([index, id]) => {
      issueInsert.run(id, index + 100)
      linkInsert.run(`link-${index}`, id)
    })
    const links = await runTestEffect(listLinksForIssue({ db, workspaceId: 'wa' }, 'i1'))
    expect({
      reads: prepares.mock.calls.length,
      total: links.length,
      resolved: links.filter((link) => link.linkedIssueTitle === 'Linked').length,
    }).toStrictEqual({ reads: 2, total: 196, resolved: 195 })
  })

  test("keeps long taxonomy membership filters below D1's bind cap", async () => {
    const { sqlite, db } = await seedDatabase()
    sqlite.exec(
      "INSERT INTO task_statuses(id,workspace_id,key,name,category,position,is_default,is_review_step) VALUES ('s','wa','todo','Todo','todo',0,1,0); UPDATE issues SET status_id='s' WHERE id='i1';",
    )
    const ids = Array.from({ length: 195 }, (_value, index) => `unknown-${index}`)
    const page = await runTestEffect(
      issues.listIssues(db, 'wa', {
        limit: 30,
        statusIds: [...ids, 's'].join(','),
        excludeTypeIds: ids.join(','),
        priorities: [...ids, 'high'].join(','),
      }),
    )
    expect(page.items.map((row) => row.id)).toStrictEqual(['i1'])
    expect(page.total).toBe(1)
  })

  test('is lazy and exposes a typed query error for D1 failures', async () => {
    const { sqlite, db } = await seedDatabase()
    sqlite.exec('ALTER TABLE issues RENAME TO unavailable_issues')
    const effect = issues.getIssue(db, 'wa', { id: 'i1' })
    const result = await runTestEffect(Effect.result(effect))
    expect(result).toHaveProperty('_tag', 'Failure')
    expect(result).toHaveProperty('failure._tag', 'DataQueryError')
    expect(result).toMatchObject({ failure: { operation: 'getIssue' } })
  })
})
