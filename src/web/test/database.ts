import type { SQLInputValue, SQLOutputValue } from 'node:sqlite'

import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { String, Predicate } from 'effect'

import { migratedDb } from '#db/test/helpers.ts'

type SqliteRow = Record<string, SQLOutputValue>

interface SqliteResult<Row> {
  success: true
  results: Row[]
  meta: { changes?: number }
}

interface SqliteStatement {
  bind: (...parameters: unknown[]) => SqliteStatement
  all: () => Promise<SqliteResult<SqliteRow>>
  raw: () => Promise<unknown[]>
  first: (column?: string) => Promise<SqliteRow | SQLOutputValue>
  run: () => Promise<SqliteResult<never>>
}

/**
 * Real migrated SQLite schema behind the D1 query interface, for domain tests only.
 *
 * @returns {{ db: D1Database; sqlite: DatabaseSync; close: () => void }} The D1 adapter, the SQLite database, and the function to close the database.
 */
export const createTestDatabase = function createTestDatabase(): {
  db: D1Database
  sqlite: ReturnType<typeof migratedDb>
  close: () => void
} {
  const sqlite = migratedDb()
  const prepare = function prepare(query: string, values: SQLInputValue[] = []): SqliteStatement {
    return {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- D1 accepts unknown bindings; SQLite performs the authoritative SQLInputValue validation when the statement executes.
      bind: (...parameters: unknown[]) => prepare(query, parameters as SQLInputValue[]),
      // oxlint-disable-next-line typescript/require-await -- D1's all() contract is Promise-based while the local SQLite query is synchronous.
      all: async () => ({ success: true, results: sqlite.prepare(query).all(...values), meta: {} }),
      // oxlint-disable-next-line typescript/require-await -- D1's raw() contract is Promise-based while the local SQLite query is synchronous.
      raw: async () => {
        const statement = sqlite.prepare(query)
        statement.setReturnArrays(true)
        return statement.all(...values)
      },
      // oxlint-disable-next-line typescript/require-await -- D1's first() contract is Promise-based while the local SQLite query is synchronous.
      first: async (column?: string) => {
        const row = sqlite.prepare(query).get(...values)
        // oxlint-disable-next-line unicorn/no-null -- D1 first() returns null for an absent row or column.
        return Predicate.isNotNullish(column) && String.isNonEmpty(column) ? (row?.[column] ?? null) : (row ?? null)
      },
      // oxlint-disable-next-line typescript/require-await -- D1's run() contract is Promise-based while the local SQLite write is synchronous.
      run: async () => {
        const result = sqlite.prepare(query).run(...values)
        return { success: true, results: [], meta: { changes: Number(result.changes) } }
      },
    }
  }
  const db = {
    prepare,
    batch: async (statements: D1PreparedStatement[]) =>
      // oxlint-disable-next-line typescript/promise-function-async -- D1 batch consumes each native all() promise concurrently without an extra async wrapper.
      Promise.all(statements.map((statement) => statement.all())),
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The SQLite adapter implements only prepare/batch for services that receive the D1 interface.
  } as unknown as D1Database
  return {
    db,
    sqlite,
    close: (): void => {
      sqlite.close()
    },
  }
}
