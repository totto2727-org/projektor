import { eq } from 'drizzle-orm'
import { Effect, Function } from 'effect'
import { onTestFinished, describe, expect, test, vi } from 'vite-plus/test'

import { schema } from '#db'
import type { MigratedDatabase } from '#db/test/helpers.ts'
import {
  DataQueryError,
  findProjectById,
  findProjectBySlug,
  findProjectIdByKey,
  findWorkspaceBySlug,
  findWorkspaceMembership,
  listProjects,
  listProjectSummaries,
  listWorkspaceMembers,
  listWorkspaces,
  listWorkspaceTokenMetadata,
  readWorkspaceBrand,
} from '#services'
import { runTestEffect } from '#tests/run-effect.ts'
import { createTestDatabase } from '@/test/database.ts'

const seedDatabase = function seedDatabase(): { sqlite: MigratedDatabase; db: D1Database } {
  const { sqlite, db, close } = createTestDatabase()
  onTestFinished(close)
  sqlite.exec(`
			INSERT INTO workspaces (id,name,slug,created_at,brand) VALUES
			 ('wa','Alpha workspace','alpha',10,'{"accent":"#abcdef","logoR2Key":"wa/brand-logo/x"}'),
			 ('wb','Beta workspace','beta',20,'{}');
			INSERT INTO users (id,email,name,created_at) VALUES
			 ('u1','one@example.com','One',1),('u2','two@example.com','Two',2);
			INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES
			 ('wa','u1','owner',20),('wa','u2','viewer',10),('wb','u2','member',30);
			INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at,archived_at) VALUES
			 ('p1','wa','Zeta','SAME','same',100,101,NULL),
			 ('p2','wa','Alpha','ARCH','archive',110,111,120),
			 ('p3','wa','Beta','BETA','beta',112,113,NULL),
			 ('p4','wb','Other tenant','SAME','same',200,201,NULL);
		`)
  return { sqlite, db }
}

describe('project/workspace pure queries', () => {
  test('retains camelCase project rows, ordering, archive opt-in and app-supplied visibility', async () => {
    const { db } = seedDatabase()
    const projects = await runTestEffect(listProjects(db, 'wa'))
    expect(projects.map((project) => project.id)).toStrictEqual(['p3', 'p1'])
    expect(projects[1]).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- This project has no configured WIP limit.
      agentWipLimit: null,
      // oxlint-disable-next-line unicorn/no-null -- An active project has no archive timestamp.
      archivedAt: null,
      createdAt: 100,
      // oxlint-disable-next-line unicorn/no-null -- The fixture has no description and its nullable column is part of the projection.
      description: null,
      id: 'p1',
      key: 'SAME',
      name: 'Zeta',
      slug: 'same',
      updatedAt: 101,
      workspaceId: 'wa',
    })
    const projectsIncludingArchived = await runTestEffect(listProjects(db, 'wa', { includeArchived: true }))
    expect(projectsIncludingArchived.map((project) => project.id)).toStrictEqual(['p2', 'p3', 'p1'])
    const visibleProjects = await runTestEffect(
      listProjects(db, 'wa', {
        visibility: eq(schema.projects.id, 'p1'),
      }),
    )
    expect(visibleProjects.map((project) => project.id)).toStrictEqual(['p1'])
  })

  test('scopes id, slug and key lookups to the explicit workspace and retains missing results', async () => {
    const { db } = seedDatabase()
    await expect(runTestEffect(findProjectById(db, 'wa', 'p4'))).resolves.toBeUndefined()
    await expect(runTestEffect(findProjectById(db, 'wa', 'p1'))).resolves.toMatchObject({ id: 'p1' })
    await expect(runTestEffect(findProjectBySlug(db, 'wa', 'same'))).resolves.toMatchObject({
      id: 'p1',
    })
    await expect(runTestEffect(findProjectBySlug(db, 'wb', 'same'))).resolves.toMatchObject({
      id: 'p4',
    })
  })

  test('resolves project keys within the requested workspace', async () => {
    const { db } = seedDatabase()
    await expect(runTestEffect(findProjectIdByKey(db, 'wa', 'SAME'))).resolves.toStrictEqual({ id: 'p1' })
    await expect(runTestEffect(findProjectIdByKey(db, 'wb', 'SAME'))).resolves.toStrictEqual({ id: 'p4' })
    await expect(runTestEffect(findProjectIdByKey(db, 'wa', 'MISSING'))).resolves.toBeUndefined()
  })

  test('retains summary column names, membership join, archive filtering and custom status counts', async () => {
    const { sqlite, db } = seedDatabase()
    const insert = sqlite.prepare(`INSERT INTO issues
			(id,workspace_id,project_id,number,title,status,status_category,labels,created_by_id,created_at,updated_at)
			VALUES (?, 'wa', 'p1', ?, 'Issue', ?, ?, '[]', 'u1', 100, 101)`)
    insert.run('i1', 1, 'backlog', '')
    insert.run('i2', 2, 'custom-done', 'done')
    insert.run('i3', 3, 'custom-working', 'in_progress')
    insert.run('i4', 4, 'cancelled', '')
    const rows = await runTestEffect(
      listProjectSummaries(db, 'u1', {
        visibility: { sql: 'p.id = ?', bindings: ['p1'] },
      }),
    )
    expect(rows.map((row) => Object.fromEntries(Object.entries(row)))).toStrictEqual([
      {
        // oxlint-disable-next-line unicorn/no-null -- The summary includes the nullable archive timestamp for active projects.
        archived_at: null,
        backlog_issue_count: 1,
        created_at: 100,
        // oxlint-disable-next-line unicorn/no-null -- The fixture has no description and its nullable column is part of the projection.
        description: null,
        id: 'p1',
        key: 'SAME',
        name: 'Zeta',
        open_issue_count: 2,
        slug: 'same',
        updated_at: 101,
        workspace_id: 'wa',
        workspace_name: 'Alpha workspace',
        workspace_slug: 'alpha',
      },
    ])
    // Even a permissive caller predicate never drops the membership relation.
    const projectSummaries = await runTestEffect(
      listProjectSummaries(db, 'u1', { visibility: { sql: '1 = 1', bindings: [] } }),
    )
    expect(projectSummaries.map((project) => project.id)).toStrictEqual(['p3', 'p1'])
    const archivedSummaries = await runTestEffect(
      listProjectSummaries(db, 'u1', { visibility: { sql: '1 = 1', bindings: [] }, includeArchived: true }),
    )
    expect(archivedSummaries.map((project) => project.id)).toStrictEqual(['p2', 'p3', 'p1'])
    await expect(
      runTestEffect(listProjectSummaries(db, 'unknown', { visibility: { sql: '1 = 1', bindings: [] } })),
    ).resolves.toStrictEqual([])
  })
})

describe('workspace retrieval', () => {
  test('loads workspace/membership relations without authorizing roles or selecting an implicit tenant', async () => {
    const { db } = seedDatabase()
    await expect(runTestEffect(listWorkspaces(db, 'u2'))).resolves.toStrictEqual([
      { createdAt: 10, id: 'wa', name: 'Alpha workspace', role: 'viewer', slug: 'alpha' },
      { createdAt: 20, id: 'wb', name: 'Beta workspace', role: 'member', slug: 'beta' },
    ])
    await expect(runTestEffect(listWorkspaces(db, 'unknown'))).resolves.toStrictEqual([])
    await expect(runTestEffect(findWorkspaceBySlug(db, 'alpha'))).resolves.toMatchObject({
      id: 'wa',
      slug: 'alpha',
    })
    await expect(runTestEffect(findWorkspaceBySlug(db, 'unknown'))).resolves.toBeUndefined()
  })

  test('scopes workspace membership and member ordering', async () => {
    const { db } = seedDatabase()
    await expect(runTestEffect(findWorkspaceMembership(db, 'wa', 'u2'))).resolves.toStrictEqual({
      joinedAt: 10,
      role: 'viewer',
      userId: 'u2',
      workspaceId: 'wa',
    })
    await expect(runTestEffect(findWorkspaceMembership(db, 'wb', 'u1'))).resolves.toBeUndefined()
    const members = await runTestEffect(listWorkspaceMembers(db, 'wa'))
    expect(members.map((member) => member.id)).toStrictEqual(['u2', 'u1'])
  })

  test('decodes stored brand JSON but does not synthesize API URLs', async () => {
    const { db } = seedDatabase()
    await expect(runTestEffect(readWorkspaceBrand(db, 'wa'))).resolves.toStrictEqual({
      accent: '#abcdef',
      logoR2Key: 'wa/brand-logo/x',
    })
    await expect(runTestEffect(readWorkspaceBrand(db, 'missing'))).resolves.toStrictEqual({})
  })

  test('returns only scoped token metadata with decoded scopes and existing descending order', async () => {
    const { sqlite, db } = seedDatabase()
    sqlite.exec(`INSERT INTO api_tokens (id,workspace_id,user_id,name,token_hash,scopes,created_at) VALUES
		 ('t1','wa','u1','First','secret1','["read"]',10),
		 ('t2','wa','u1','Second','secret2','["write"]',20),
		 ('t3','wb','u2','Other','secret3','["read"]',30);`)
    await expect(runTestEffect(listWorkspaceTokenMetadata(db, 'wa'))).resolves.toStrictEqual([
      {
        createdAt: 20,
        // oxlint-disable-next-line unicorn/no-null -- This token was created without an expiry.
        expiresAt: null,
        id: 't2',
        // oxlint-disable-next-line unicorn/no-null -- A newly issued token has no last-use timestamp.
        lastUsedAt: null,
        name: 'Second',
        scopes: ['write'],
      },
      {
        createdAt: 10,
        // oxlint-disable-next-line unicorn/no-null -- This token was created without an expiry.
        expiresAt: null,
        id: 't1',
        // oxlint-disable-next-line unicorn/no-null -- A newly issued token has no last-use timestamp.
        lastUsedAt: null,
        name: 'First',
        scopes: ['read'],
      },
    ])
  })

  test('defers I/O and reports database failures through the typed Effect channel', async () => {
    const { db } = seedDatabase()
    const cause = new DOMException('database unavailable', 'InvalidStateError')
    const prepare = vi.spyOn(db, 'prepare').mockImplementation(() => {
      throw cause
    })
    const query = listProjects(db, 'wa')
    expect(prepare).not.toHaveBeenCalled()
    const failure = await runTestEffect(
      query.pipe(
        Effect.match({
          onSuccess: Function.constVoid,
          onFailure: (error) => error,
        }),
      ),
    )
    expect(prepare).toHaveBeenCalledOnce()
    expect(failure).toBeInstanceOf(DataQueryError)
    expect(failure).toHaveProperty('_tag', 'DataQueryError')
    expect(failure).toMatchObject({ cause, operation: 'listProjects' })
  })
})
