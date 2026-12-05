// oxlint-disable-next-line rules/no-node-imports -- The slug backfill starts from an empty database and seeds collisions before applying migration 0035.
import { DatabaseSync } from 'node:sqlite'

import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Effect, FileSystem, Path, String, Iterable } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { loadMigrations, migratedDb, readMigration } from './helpers.ts'

const FTS5_PATTERN = new RegExp(`\\b${asciiCaseInsensitiveSource('fts5')}\\b`, 'u')
const ISSUES_FTS_PATTERN = new RegExp(`\\b${asciiCaseInsensitiveSource('issues_fts')}\\b`, 'u')

const paths = await runTestEffect(Effect.provide(Path.Path, NodePath.layer))
const MIGRATIONS_DIR = paths.join(import.meta.dirname, '../../../migrations')
const migrationText = new TextDecoder('utf-8', { ignoreBOM: true })

const archivedFiles = async (): Promise<string[]> => {
  const entries = await runTestEffect(
    Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readDirectory(MIGRATIONS_DIR)).pipe(
      Effect.provide(NodeFileSystem.layer),
    ),
  )
  return entries.filter((file) => file.endsWith('.sql')).toSorted()
}

const archivedSql = async (file: string): Promise<string> => {
  const bytes = await runTestEffect(
    Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFile(paths.join(MIGRATIONS_DIR, file))).pipe(
      Effect.provide(NodeFileSystem.layer),
    ),
  )
  return migrationText.decode(bytes)
}

const splitStatements = (sql: string): string[] =>
  sql
    .replaceAll(/--[^\n]*/gu, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => String.isNonEmpty(statement))

const applyPreSlugMigrations = (db: DatabaseSync, preSlugSql: string[]): void => {
  Iterable.forEach(preSlugSql, (sql): void => {
    const supported = splitStatements(sql).filter((stmt) => !FTS5_PATTERN.test(stmt) && !ISSUES_FTS_PATTERN.test(stmt))
    Iterable.forEach(supported, (statement) => {
      db.exec(statement)
    })
  })
}

describe('migrations', () => {
  test('apply cleanly in order against a fresh database', () => {
    expect(() => migratedDb()).not.toThrow()
  })

  test('discovers every root migration file in filename order', async () => {
    const files = await archivedFiles()
    expect(files.length).toBeGreaterThan(0)
    expect(loadMigrations()).toStrictEqual(await Promise.all(files.map(async (file) => archivedSql(file))))
  })

  test('reports a missing migration with its literal native filename', async () => {
    const name = 'missing # migration %.sql'
    await expect(readMigration(name)).rejects.toMatchObject({ code: 'ENOENT', path: paths.join(MIGRATIONS_DIR, name) })
  })

  test('creates the core tables', () => {
    const db = migratedDb()
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
    const tables = rows.map((row) => row.name)
    expect(tables).toStrictEqual(
      expect.arrayContaining(['workspaces', 'users', 'workspace_members', 'projects', 'issues']),
    )
  })
})

describe('schema constraints', () => {
  test('rejects a NULL in a NOT NULL column', () => {
    const db = migratedDb()
    expect(() =>
      // oxlint-disable-next-line unicorn/no-null -- Bind SQL NULL to exercise SQLite’s actual NOT NULL constraint.
      db.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)').run('w1', null, 'acme', 0),
    ).toThrow('NOT NULL constraint failed: workspaces.name')
  })

  test('rejects a duplicate value in a UNIQUE column (workspaces.slug)', () => {
    const db = migratedDb()
    db.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)').run('w1', 'Acme', 'acme', 0)
    expect(() =>
      db
        .prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
        .run('w2', 'Acme Two', 'acme', 0),
    ).toThrow('UNIQUE constraint failed: workspaces.slug')
  })

  test('rejects a duplicate value in a UNIQUE column (users.email)', () => {
    const db = migratedDb()
    db.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)').run('u1', 'a@example.com', 'A', 0)
    expect(() =>
      db
        .prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)')
        .run('u2', 'a@example.com', 'A2', 0),
    ).toThrow('UNIQUE constraint failed: users.email')
  })

  test('rejects a foreign key violation (workspace_members.workspace_id -> workspaces)', () => {
    const db = migratedDb()
    db.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)').run('u1', 'a@example.com', 'A', 0)
    expect(() =>
      db
        .prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)')
        .run('no-such-workspace', 'u1', 'member', 0),
    ).toThrow('FOREIGN KEY constraint failed')
  })

  test('cascades workspace deletion to its members', () => {
    const db = migratedDb()
    db.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)').run('w1', 'Acme', 'acme', 0)
    db.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)').run('u1', 'a@example.com', 'A', 0)
    db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)').run(
      'w1',
      'u1',
      'member',
      0,
    )

    db.prepare('DELETE FROM workspaces WHERE id = ?').run('w1')

    const rows = db.prepare('SELECT * FROM workspace_members WHERE workspace_id = ?').all('w1')
    expect(rows).toHaveLength(0)
  })

  test('rejects a duplicate issue number within the same project (composite UNIQUE index)', () => {
    const db = migratedDb()
    db.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)').run('w1', 'Acme', 'acme', 0)
    db.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)').run('u1', 'a@example.com', 'A', 0)
    db.prepare(
      'INSERT INTO projects (id, workspace_id, name, key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('p1', 'w1', 'Acme Project', 'ACME', 0, 0)
    db.prepare(
      `INSERT INTO issues (id, workspace_id, project_id, number, title, created_by_id, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('i1', 'w1', 'p1', 1, 'First issue', 'u1', 0, 0)

    expect(() =>
      db
        .prepare(
          `INSERT INTO issues (id, workspace_id, project_id, number, title, created_by_id, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run('i2', 'w1', 'p1', 1, 'Duplicate number', 'u1', 0, 0),
    ).toThrow('UNIQUE constraint failed: issues.project_id, issues.number')
  })
})

describe('project slug migration', () => {
  /*
   * PROJ-376: the 0035 backfill must not violate its own unique index when two
   * pre-existing projects in the same workspace slugify to the same value —
   * this previously aborted the whole migration on real data (opus review finding).
   */
  test('0035_project_slug backfill dedupes colliding slugs instead of aborting', async () => {
    const migrationFiles = await archivedFiles()
    const preSlugFiles = migrationFiles.filter((file) => file < '0035')
    const slugFile = migrationFiles.find((file) => file.startsWith('0035'))
    assert.exists(slugFile, 'Expected a 0035 migration file')

    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA foreign_keys = ON;')
    const preSlugSql = await Promise.all(preSlugFiles.map(async (file) => archivedSql(file)))
    applyPreSlugMigrations(db, preSlugSql)

    db.prepare('INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)').run('w1', 'Acme', 'acme', 0)
    // Two projects that slugify to the same base value ("start-line").
    db.prepare(
      'INSERT INTO projects (id, workspace_id, name, key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('p1', 'w1', 'Start Line', 'SL', 0, 0)
    db.prepare(
      'INSERT INTO projects (id, workspace_id, name, key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('p2', 'w1', 'Start_Line', 'SL2', 1, 1)

    const slugSql = await archivedSql(slugFile)
    expect(() => {
      Iterable.forEach(splitStatements(slugSql), (stmt) => {
        db.exec(stmt)
      })
    }).not.toThrow()

    const rows = db.prepare('SELECT id, slug FROM projects ORDER BY id').all()
    const slugs = rows.map((row) => row.slug)
    expect(new Set(slugs).size).toBe(2)
    expect(slugs).toContain('start-line')
    expect(slugs).toContain('start-line-2')
  })
})
