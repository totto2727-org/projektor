// oxlint-disable-next-line rules/no-node-imports -- Read historical migration URLs so %23 resolves to a literal hash and an unescaped # starts a fragment.
import { readFile } from 'node:fs/promises'
// oxlint-disable-next-line rules/no-node-imports -- Each adoption case owns an empty SQLite database and builds its own Wrangler migration ledger, including the 0068 gap.
import { DatabaseSync } from 'node:sqlite'

import { NodeServices } from '@effect/platform-node'
import { inlineSqlParams, MigrationError, runMigrations } from 'alchemy/SQL/Migrations/index'
import type { MigrationRun, SqlExecutor } from 'alchemy/SQL/Migrations/index'
import { Iterable, Effect, Path } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { sha256Hex } from '#contracts/sha256.ts'
import { listMigrationFiles } from '#db/test/helpers.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { sqliteRowsFields } from '#tests/sqlite-records.ts'

type SQLiteRows = ReturnType<ReturnType<DatabaseSync['prepare']>['all']>
type SQLiteColumn = SQLiteRows[number][string]

const directory = new URL('migrations/', import.meta.url)
const pending = '0068_wiki_draft_heads.sql'
const alreadyApplied = '0069_attachment_review_status.sql'

const unknownName = 'unrecognized_fixture_migration.sql'
const seedHistory = async function seedHistory(db: DatabaseSync, lastName: string): Promise<Map<string, string>> {
  db.exec(`
  CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);
`)
  const filenames = await listMigrationFiles()
  const files = filenames.filter((name) => name <= alreadyApplied)
  const insertApplied = db.prepare('INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)')
  const hashes = new Map<string, string>()
  const migrations = await Promise.all(
    files.map(async (name) => {
      const sql = await readFile(new URL(name, directory), 'utf8')
      return { name, sql, hash: await sha256Hex(sql) }
    }),
  )
  Iterable.forEach(migrations, ({ name, sql, hash }) => {
    hashes.set(name, hash)
    if (name === pending) {
      return
    }
    db.exec(sql)
    insertApplied.run(name, '2026-11-19 00:00:00')
  })
  if (lastName === unknownName) {
    insertApplied.run(unknownName, '2026-11-19 00:00:00')
  }
  db.exec(`
  INSERT INTO users(id, email, name, created_at) VALUES ('fixture', 'fixture@example.test', 'Fixture', 123);
  INSERT INTO workspaces(id, name, slug, created_at) VALUES ('workspace', 'Workspace', 'fixture-workspace', 123);
  INSERT INTO attachments(id, workspace_id, r2_key, filename, content_type, size, entity_type, entity_id, created_by_id, created_at, kind, review_status)
  VALUES ('attachment', 'workspace', 'fixture-key', 'notes.txt', 'text/plain', 7, 'issue', 'issue', 'fixture', 123, 'file', 'in_review');
`)

  return hashes
}
interface HistoryReaders {
  originals: () => SQLiteRows
  ledger: () => SQLiteRows
  users: () => SQLiteRows
  attachments: () => SQLiteRows
  integrity: () => [ReturnType<typeof sqliteRowsFields>, SQLiteRows]
  draftHeads: () => SQLiteColumn[]
}
const historyReaders = function historyReaders(db: DatabaseSync): HistoryReaders {
  const originals = (): SQLiteRows => db.prepare('SELECT id, name, applied_at FROM d1_migrations ORDER BY id').all()
  const ledger = (): SQLiteRows =>
    db.prepare('SELECT id, name, hash, applied_at FROM __alchemy_migrations ORDER BY id').all()
  const users = (): SQLiteRows => db.prepare('SELECT * FROM users ORDER BY id').all()
  const attachments = (): SQLiteRows => db.prepare('SELECT * FROM attachments ORDER BY id').all()
  const integrity = (): [ReturnType<typeof sqliteRowsFields>, SQLiteRows] => [
    sqliteRowsFields(db.prepare('PRAGMA integrity_check').all()),
    db.prepare('PRAGMA foreign_key_check').all(),
  ]
  const draftHeads = (): SQLiteColumn[] =>
    db
      .prepare('PRAGMA table_info(wiki_draft_heads)')
      .all()
      .map(({ name }) => name)
  return { originals, ledger, users, attachments, integrity, draftHeads }
}
interface HistoryFixture extends HistoryReaders {
  run: (stamped: { table?: string }) => Promise<MigrationRun>
  initialHistory: SQLiteRows
  initialUsers: SQLiteRows
  initialAttachments: SQLiteRows
  hashes: Map<string, string>
}
const execute = <A>(sql: string, body: () => A): Effect.Effect<A, MigrationError> =>
  Effect.try({
    catch: (cause) => new MigrationError({ message: `SQLite fixture failed: ${sql}`, cause }),
    try: body,
  })

const prepareHistory = async function prepareHistory(db: DatabaseSync, lastName: string): Promise<HistoryFixture> {
  const hashes = await seedHistory(db, lastName)
  const { originals, ledger, users, attachments, integrity, draftHeads } = historyReaders(db)
  const initialHistory = originals()
  const initialUsers = users()
  const initialAttachments = attachments()
  expect(initialAttachments).toMatchObject([{ id: 'attachment', review_status: 'in_review' }])
  expect(initialHistory.at(-1)?.name).toBe(lastName)
  expect(initialHistory.map(({ name }) => name)).not.toContain(pending)
  expect(draftHeads()).toStrictEqual([])

  const executor: SqlExecutor = {
    dialect: 'sqlite',
    query: (sql, params) => execute(sql, () => db.prepare(inlineSqlParams(sql, params ?? [], 'sqlite')).all()),
    batch: (statements) => {
      const sql = statements.map((statement) => `${statement}\n;`).join('\n')
      return execute(sql, () => {
        db.exec(sql)
      })
    },
  }
  const run = async (stamped: { table?: string }): Promise<MigrationRun> =>
    runTestEffect(
      Effect.gen(function* () {
        const path = yield* Path.Path
        const dir = yield* path.fromFileUrl(directory)
        return yield* runMigrations({ input: { dir }, stamped, withExecutor: (apply) => apply(executor) })
      }).pipe(Effect.provide(NodeServices.layer)),
    )
  return {
    run,
    draftHeads,
    originals,
    users,
    attachments,
    integrity,
    initialHistory,
    initialUsers,
    initialAttachments,
    hashes,
    ledger,
  }
}

describe('covers standard database migration adoption', () => {
  test('rejects an unknown Wrangler filename without writing', async () => {
    expect.hasAssertions()
    using db = new DatabaseSync(':memory:')
    const fixture = await prepareHistory(db, unknownName)
    const operation = fixture.run({})
    await expect(operation).rejects.toHaveProperty('_tag', 'MigrationHistoryConflictError')
    await expect(operation).rejects.toMatchObject({ table: 'd1_migrations', unmatched: [unknownName] })
    expect({
      draftHeads: fixture.draftHeads(),
      integrity: fixture.integrity(),
      migrationColumns: db.prepare('PRAGMA table_info(__alchemy_migrations)').all(),
      history: fixture.originals(),
      users: fixture.users(),
      attachments: fixture.attachments(),
    }).toStrictEqual({
      draftHeads: [],
      integrity: [[{ integrity_check: 'ok' }], []],
      migrationColumns: [],
      history: fixture.initialHistory,
      users: fixture.initialUsers,
      attachments: fixture.initialAttachments,
    })
  })

  test('adopts Wrangler history and fills the 0068 gap', async () => {
    expect.hasAssertions()
    using db = new DatabaseSync(':memory:')
    const fixture = await prepareHistory(db, alreadyApplied)
    const first = await fixture.run({})
    expect({
      table: first.resolved.table,
      history: fixture.originals(),
      users: fixture.users(),
      attachments: fixture.attachments(),
      integrity: fixture.integrity(),
      draftHeads: fixture.draftHeads(),
    }).toStrictEqual({
      table: '__alchemy_migrations',
      history: fixture.initialHistory,
      users: fixture.initialUsers,
      attachments: fixture.initialAttachments,
      integrity: [[{ integrity_check: 'ok' }], []],
      draftHeads: ['workspace_id', 'user_id', 'page_id', 'revision'],
    })
    const adopted = fixture.ledger()
    const generatedTimestamp: unknown = expect.any(String)
    expect(adopted.map(({ name, hash, applied_at }) => ({ name, hash, applied_at }))).toStrictEqual([
      ...fixture.initialHistory.map(({ name, applied_at }) => ({
        name,
        hash: fixture.hashes.get(String(name)),
        applied_at,
      })),
      { name: pending, hash: fixture.hashes.get(pending), applied_at: generatedTimestamp },
    ])

    await expect(fixture.run({ table: first.resolved.table })).resolves.toStrictEqual(first)
    expect({
      ledger: fixture.ledger(),
      history: fixture.originals(),
      users: fixture.users(),
      attachments: fixture.attachments(),
      integrity: fixture.integrity(),
    }).toStrictEqual({
      ledger: adopted,
      history: fixture.initialHistory,
      users: fixture.initialUsers,
      attachments: fixture.initialAttachments,
      integrity: [[{ integrity_check: 'ok' }], []],
    })
  })
})
