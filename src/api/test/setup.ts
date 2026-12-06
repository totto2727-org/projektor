import { beforeAll, beforeEach } from '@effect/vitest'
import { String } from 'effect'

import { configureCore, env } from './fixture-api.ts'
import { MIGRATIONS } from './migrations.ts'
import { resetRateLimits } from './rate-limit-reset.ts'

/*
 * Strip line comments before splitting on ; — Drizzle breakpoints and any
 * semicolons inside comments (e.g. "ON CONFLICT; old windows are") would
 * otherwise produce spurious fragments. D1 batch executes the prepared
 * statements in the supplied order without a separate RPC for every statement.
 */
const splitStatements = function splitStatements(sql: string): string[] {
  return sql
    .replaceAll(/--[^\n]*/gu, '')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => String.isNonEmpty(statement))
}

// Migrations run through the test-only Core fixture entrypoint. The actual public
// API Worker has no persistent storage bindings.
beforeAll(async () => {
  const statements = MIGRATIONS.flatMap((sql) => splitStatements(sql)).map((statement) => env.DB.prepare(statement))
  await env.DB.batch(statements)
})

/* The @cloudflare/vitest-pool-workers package has isolated storage per file since version 0.13.
 * The old `isolatedStorage` per-test rollback was removed. The transient
 * rate-limit counter therefore accumulates across tests in a file and trips the
 * low test limits (AUTH_LIMIT=3). Reset it before each test so every test starts
 * from a clean window — restoring the per-test freshness the old isolation gave. */
beforeEach(async () => {
  await resetRateLimits()
  await configureCore()
})
