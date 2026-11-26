import { Array, Iterable } from 'effect'
import { afterEach, describe, expect, test } from 'vite-plus/test'

import { seedDefaultCustomFields } from '#commands/custom-fields.ts'
import { createWorkspace } from '#commands/workspaces.ts'
import { createTestDatabase } from '@/test/database.ts'

const databases: ReturnType<typeof createTestDatabase>[] = []

const fixture = function fixture() {
  const database = createTestDatabase()
  databases.push(database)
  // The node fixture omits FTS5. This mirror checks provisioning writes, not search behavior.
  database.sqlite.exec(`CREATE TABLE wiki_fts (page_id TEXT, workspace_id TEXT, title TEXT, content TEXT, tags TEXT);
    INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.test','User',1);`)
  let batches = 0
  // Model D1 batch atomicity explicitly: the general node fixture uses Promise.all.
  const db = new Proxy(database.db, {
    get(target, key): unknown {
      if (key !== 'batch') {
        return Reflect.get(target, key)
      }
      return async (statements: D1PreparedStatement[]) => {
        batches += 1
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
    },
  })
  const count = (table: string) => database.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n
  return { ...database, db, count, batches: () => batches }
}

describe('atomic workspace provisioning', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('creates ownership and complete default configuration in one batch', async () => {
    const testFixture = fixture()
    const workspace = await createWorkspace(testFixture.db, 'u', { name: 'Workspace', slug: 'workspace' })
    expect(testFixture.batches()).toBe(1)
    expect(testFixture.count('workspaces')).toBe(1)
    expect(
      testFixture.sqlite.prepare('SELECT user_id,role FROM workspace_members WHERE workspace_id=?').get(workspace.id),
    ).toMatchObject({ role: 'owner', user_id: 'u' })
    expect(testFixture.count('task_types')).toBe(4)
    expect(testFixture.count('task_statuses')).toBe(6)
    expect(testFixture.count('custom_field_definitions')).toBe(1)
    expect(testFixture.count('wiki_pages')).toBe(4)
    expect(testFixture.count('wiki_fts')).toBe(1)
    await seedDefaultCustomFields(testFixture.db, workspace.id)
    await seedDefaultCustomFields(testFixture.db, workspace.id)
    expect(testFixture.count('custom_field_definitions')).toBe(1)
  })

  test('rolls back every earlier seed when a late wiki template fails and permits retry', async () => {
    expect.hasAssertions()
    const testFixture = fixture()
    testFixture.sqlite.exec(`CREATE TRIGGER fail_template BEFORE INSERT ON wiki_pages WHEN NEW.is_template=1
      BEGIN SELECT RAISE(ABORT,'template failure'); END;`)
    await expect(createWorkspace(testFixture.db, 'u', { name: 'Workspace', slug: 'workspace' })).rejects.toThrow(
      'template failure',
    )
    Iterable.forEach(
      [
        'workspaces',
        'workspace_members',
        'task_types',
        'task_statuses',
        'custom_field_definitions',
        'wiki_pages',
        'wiki_fts',
      ],
      (table) => {
        expect(testFixture.count(table)).toBe(0)
      },
    )
    testFixture.sqlite.exec('DROP TRIGGER fail_template')
    await expect(createWorkspace(testFixture.db, 'u', { name: 'Workspace', slug: 'workspace' })).resolves.toMatchObject(
      {
        slug: 'workspace',
      },
    )
    expect(testFixture.count('workspaces')).toBe(1)
  })

  test('does not leave a tenant when its owner does not exist', async () => {
    const testFixture = fixture()
    await expect(createWorkspace(testFixture.db, 'missing', { name: 'Workspace', slug: 'workspace' })).rejects.toThrow(
      'FOREIGN KEY constraint failed',
    )
    expect(testFixture.count('workspaces')).toBe(0)
    expect(testFixture.count('workspace_members')).toBe(0)
  })
})
