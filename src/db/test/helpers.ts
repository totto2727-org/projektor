// oxlint-disable-next-line rules/no-node-imports -- Synchronous SQLite callers need to reread migrations and throw for missing files before returning a database. Effect FileSystem is asynchronous.
import { readdirSync, readFileSync } from 'node:fs'
// oxlint-disable-next-line rules/no-node-imports -- This fixture opens the native database, applies migrations synchronously and hands the open handle to its caller.
import { DatabaseSync } from 'node:sqlite'

import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Effect, FileSystem, Iterable, Layer, Path, String } from 'effect'
import type { PlatformError } from 'effect'

import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'

const FTS5_PATTERN = new RegExp(`\\b${asciiCaseInsensitiveSource('fts5')}\\b`, 'u')
const SEARCH_TABLE_PATTERN = new RegExp(
  `\\b(?:${asciiCaseInsensitiveSource('issues')}|${asciiCaseInsensitiveSource('wiki')})${asciiCaseInsensitiveSource('_fts')}\\b`,
  'u',
)

const migrationFileServices = Layer.merge(NodeFileSystem.layer, NodePath.layer)

const runMigrationFileEffect = async function runMigrationFileEffect<A>(
  program: Effect.Effect<A, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path>,
): Promise<A> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- Node tests await migration filesystem effects through this fixture boundary.
  return Effect.runPromise(
    program.pipe(
      Effect.provide(migrationFileServices),
      Effect.mapError((failure) => failure.cause ?? failure),
    ),
  )
}

const paths = await runMigrationFileEffect(Path.Path)
const MIGRATIONS_DIR = paths.join(import.meta.dirname, '../../../migrations')
const migrationText = new TextDecoder('utf-8', { ignoreBOM: true })

/*
 * Mirrors src/api/test/migrations.ts's statement splitting: DatabaseSync.exec()
 * runs one statement at a time, and comments/semicolons in Drizzle's SQL output would
 * otherwise produce spurious empty fragments.
 */
const splitStatements = function splitStatements(sql: string): string[] {
  return sql
    .replaceAll(/--[^\n]*/gu, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => String.isNonEmpty(statement))
}

export const listMigrationFiles = async function listMigrationFiles(): Promise<string[]> {
  const entries = await runMigrationFileEffect(
    Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readDirectory(MIGRATIONS_DIR)),
  )
  return entries.filter((name) => name.endsWith('.sql')).toSorted()
}

export const readMigration = async function readMigration(filename: string): Promise<string> {
  const bytes = await runMigrationFileEffect(
    Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFile(paths.join(MIGRATIONS_DIR, filename))),
  )
  return migrationText.decode(bytes)
}

export const loadMigrations = function loadMigrations(): string[] {
  return (
    // oxlint-disable-next-line node/no-sync -- Each fixture discovers the current directory at call time so a missing directory throws before the database is returned.
    readdirSync(MIGRATIONS_DIR)
      .filter((file) => file.endsWith('.sql'))
      .toSorted()
      // oxlint-disable-next-line node/no-sync -- Read the sorted migrations in order so an unreadable file throws during synchronous database setup.
      .map((file) => readFileSync(paths.join(MIGRATIONS_DIR, file), 'utf8'))
  )
}

/**
 * A fresh in-memory SQLite DB with every migration applied in order, FK enforcement on.
 *
 * @returns {DatabaseSync} The open SQLite database. The caller closes it.
 */
export const migratedDb = function migratedDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')
  Iterable.forEach(loadMigrations(), (sql): void => {
    Iterable.forEach(splitStatements(sql), (stmt) => {
      /*
       * Node:sqlite's bundled build doesn't consistently ship the fts5 module
       * across Node patch versions; production D1/Cloudflare sqlite does.
       * Skip fts5-dependent statements here rather than gate tests on it.
       */
      if (FTS5_PATTERN.test(stmt) || SEARCH_TABLE_PATTERN.test(stmt)) {
        return
      }
      db.exec(stmt)
    })
  })
  return db
}

export type MigratedDatabase = ReturnType<typeof migratedDb>
