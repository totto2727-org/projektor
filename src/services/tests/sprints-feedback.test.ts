import { Effect } from 'effect'
import { onTestFinished, describe, expect, test, vi } from 'vite-plus/test'

import { DataQueryError } from '#services/errors.ts'
import { findFeedbackSourceById, listFeedback, listFeedbackSources, readFeedbackSummary } from '#services/feedback.ts'
import { findSprintById, listSprints } from '#services/sprints.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'
import { createTestDatabase } from '@/test/database.ts'

const seedDatabase = function seedDatabase(): ReturnType<typeof createTestDatabase> {
  const database = createTestDatabase()
  onTestFinished(database.close)
  const { sqlite } = database
  sqlite.exec(`
			INSERT INTO workspaces (id,name,slug,created_at) VALUES ('wa','A','a',1),('wb','B','b',1);
			INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.com','User',1);
			INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
			 ('pa','wa','A','A','a',1,1),('pa2','wa','A2','A2','a2',1,1),('pb','wb','B','B','b',1,1);
			INSERT INTO sprints (id,workspace_id,project_id,name,status,created_at,updated_at) VALUES
			 ('s2','wa','pa','Later','active',20,21),('s1','wa','pa','Earlier','planned',10,11),
			 ('s3','wa','pa2','Other project','completed',30,31),('sb','wb','pb','Other tenant','planned',5,6);
			INSERT INTO feedback_sources (id,token_hash,workspace_id,project_id,name,allowed_origins,created_by,created_at,revoked_at) VALUES
			 ('sa','hash-a','wa','pa','A source','["https://a.example"]','u',10,NULL),
			 ('sa2','hash-a2','wa','pa','Second source',NULL,'u',20,25),
			 ('sb','hash-b','wb','pb','B source',NULL,'u',30,NULL);
			INSERT INTO feedback (id,source_id,workspace_id,project_id,rating,rating_scale,body,app_version,status,created_at) VALUES
			 ('f1','sa','wa','pa',1,'thumbs','Comment','1','new',10),
			 ('f2','sa','wa','pa',-1,'thumbs',NULL,'1','reviewed',20),
			 ('f3','sa','wa','pa',5,'five_star','','1','actioned',30),
			 ('f4','sa','wa','pa',NULL,NULL,'Text',NULL,'new',40),
			 ('f5','sa2','wa','pa',3,'five_star','Other','2','new',50),
			 ('fb','sb','wb','pb',1,'thumbs','Tenant B','1','new',60);
		`)
  return database
}

describe('sprint and feedback database read models', () => {
  test('retains sprint model columns, creation ordering and explicit workspace/project scope', async () => {
    expect.hasAssertions()
    const { db } = seedDatabase()
    const rows = await runTestEffect(listSprints(db, 'wa', { projectId: 'pa' }))
    expect(rows.map((row) => row.id)).toStrictEqual(['s1', 's2'])
    expect(rows[0]).toStrictEqual({
      createdAt: 10,
      // oxlint-disable-next-line unicorn/no-null -- The planned sprint has no persisted end date.
      endDate: null,
      // oxlint-disable-next-line unicorn/no-null -- The sprint row includes its unset goal.
      goal: null,
      id: 's1',
      name: 'Earlier',
      projectId: 'pa',
      // oxlint-disable-next-line unicorn/no-null -- The planned sprint has no persisted start date.
      startDate: null,
      status: 'planned',
      updatedAt: 11,
      workspaceId: 'wa',
    })
    await expect(runTestEffect(listSprints(db, 'wa', { projectId: 'pb' }))).resolves.toStrictEqual([])
    await runInOrder(['sb', 'missing'], async (id): Promise<void> => {
      await expect(runTestEffect(findSprintById(db, 'wa', id))).resolves.toBeUndefined()
    })
    await expect(runTestEffect(findSprintById(db, 'wa', 's2'))).resolves.toStrictEqual(rows[1])
  })
})

describe('feedback database read models', () => {
  test('retains raw feedback list rows, descending order and combined filters', async () => {
    const { db } = seedDatabase()
    const rows = await runTestEffect(listFeedback(db, 'wa', { projectId: 'pa' }))
    expect(rows.map((row) => row.id)).toStrictEqual(['f5', 'f4', 'f3', 'f2', 'f1'])
    expect({ ...rows[4] }).toStrictEqual({
      app_version: '1',
      body: 'Comment',
      created_at: 10,
      id: 'f1',
      // oxlint-disable-next-line unicorn/no-null -- The feedback has not been converted to an issue.
      linked_issue_id: null,
      rating: 1,
      rating_scale: 'thumbs',
      source_id: 'sa',
      source_name: 'A source',
      // oxlint-disable-next-line unicorn/no-null -- The feedback was submitted without a source URL.
      source_url: null,
      status: 'new',
      // oxlint-disable-next-line unicorn/no-null -- The anonymous submission has no submitter label.
      submitter_label: null,
    })
    const result = await runTestEffect(listFeedback(db, 'wa', { projectId: 'pa', sourceId: 'sa', status: 'new' }))
    expect(result.map((row) => row.id)).toStrictEqual(['f4', 'f1'])
    await expect(runTestEffect(listFeedback(db, 'wa', { projectId: 'pb' }))).resolves.toStrictEqual([])
  })

  test('retains source/version aggregate counts, null groups and SQL average semantics', async () => {
    const { db } = seedDatabase()
    const rows = await runTestEffect(readFeedbackSummary(db, 'wa', { projectId: 'pa' }))
    const columnValues = rows.map((row) => Object.fromEntries(Object.entries(row)))
    expect(columnValues).toStrictEqual([
      {
        app_version: '2',
        five_star_avg: 3,
        five_star_total: 1,
        last_seen_at: 50,
        source_id: 'sa2',
        source_name: 'Second source',
        thumbs_total: 0,
        thumbs_up: 0,
        total: 1,
        with_comment_count: 1,
      },
      {
        // oxlint-disable-next-line unicorn/no-null -- SQL groups feedback without a version under NULL.
        app_version: null,
        // oxlint-disable-next-line unicorn/no-null -- SQLite AVG returns NULL when a group has no five-star ratings.
        five_star_avg: null,
        five_star_total: 0,
        last_seen_at: 40,
        source_id: 'sa',
        source_name: 'A source',
        thumbs_total: 0,
        thumbs_up: 0,
        total: 1,
        with_comment_count: 1,
      },
      {
        app_version: '1',
        five_star_avg: 5,
        five_star_total: 1,
        last_seen_at: 30,
        source_id: 'sa',
        source_name: 'A source',
        thumbs_total: 2,
        thumbs_up: 1,
        total: 3,
        with_comment_count: 1,
      },
    ])
    await expect(runTestEffect(readFeedbackSummary(db, 'wa', { projectId: 'pb' }))).resolves.toStrictEqual([])
  })
})

describe('feedback source metadata and query errors', () => {
  test('retains raw source metadata and revoked rows without producing API previews', async () => {
    expect.hasAssertions()
    const { db } = seedDatabase()
    const rows = await runTestEffect(listFeedbackSources(db, 'wa', { projectId: 'pa' }))
    expect(rows.map((row) => row.id)).toStrictEqual(['sa2', 'sa'])
    expect({ ...rows[0] }).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- The raw source row preserves its unset origin list.
      allowed_origins: null,
      created_at: 20,
      // oxlint-disable-next-line unicorn/no-null -- The raw source row includes its unset description.
      description: null,
      id: 'sa2',
      is_active: 1,
      name: 'Second source',
      revoked_at: 25,
      token_hash: 'hash-a2',
    })
    const source = await runTestEffect(findFeedbackSourceById(db, 'wa', 'sa'))
    expect({ ...source }).toStrictEqual({
      ...rows[1],
      project_id: 'pa',
    })
    await runInOrder(['sb', 'missing'], async (id): Promise<void> => {
      await expect(runTestEffect(findFeedbackSourceById(db, 'wa', id))).resolves.toBeNull()
    })
    await expect(runTestEffect(listFeedbackSources(db, 'wa', { projectId: 'pb' }))).resolves.toStrictEqual([])
  })

  test('defers I/O and reports tagged query errors without app semantics', async () => {
    const database = createTestDatabase()
    onTestFinished(database.close)
    const { db } = database
    // oxlint-disable-next-line rules/require-tagged-error -- SQLite driver failures can expose untagged errors that DataQueryError must retain as their cause.
    const cause = new Error('database unavailable')
    const prepare = vi.spyOn(db, 'prepare').mockImplementation(() => {
      throw cause
    })
    const effect = listFeedback(db, 'wa', { projectId: 'pa' })
    expect(prepare).not.toHaveBeenCalled()
    const result = await runTestEffect(Effect.flip(effect))
    expect(prepare).toHaveBeenCalledOnce()
    expect(result).toBeInstanceOf(DataQueryError)
    expect(result).toHaveProperty('_tag', 'DataQueryError')
    expect(result).toMatchObject({ cause, operation: 'listFeedback' })
  })
})
