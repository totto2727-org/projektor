import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { RunnableQuery } from 'drizzle-orm/runnable-query'
import { Array, Iterable } from 'effect'

export const prepareQuery = function prepareQuery(
  db: D1Database,
  query: Readonly<{ sql: string; params: unknown[] }>,
): D1PreparedStatement {
  return db.prepare(query.sql).bind(...query.params)
}

/*
 * Cloudflare D1 rejects any query carrying more than 100 bound parameters. A query
 * whose parameter count grows with an input array — drizzle `inArray`, a raw `IN (...)`,
 * or a batched mutation keyed by ids — will therefore throw at runtime once the array is
 * large enough (manifesting as a 500). The boundary is invisible in tests: the vitest
 * runner backs D1 with SQLite, whose limit is 32766, so an un-chunked query passes CI and
 * only fails on real D1.
 *
 * A set-based read can bind the IDs once through json_each(?). Use a D1 batch when
 * all statements are known up front and the operation needs one transaction.
 * Use inChunks for sequential operations that must stop after a failed chunk.
 */
const D1_BOUND_PARAM_LIMIT = 100

/*
 * PROJ-518: shared by services/issues.ts (issues_fts) and services/wiki.ts (wiki_fts) —
 * FTS5 MATCH treats bare input as query syntax (AND/OR/NOT, column filters, prefix "*",
 * etc). Wrap each whitespace-separated token in double quotes so raw user text is always
 * treated as a literal phrase search, never interpreted as FTS query syntax.
 */
export const sanitizeFtsQuery = function sanitizeFtsQuery(query: string): string {
  return query
    .trim()
    .split(/\s+/u)
    .filter((token) => Boolean(token) && /\w/u.test(token))
    .map((token) => `"${token.replaceAll('"', '""')}"`)
    .join(' ')
}

// Reserve ten binds for the query's fixed predicates.
const RESERVED_BINDS = 10
const CHUNK_SIZE = D1_BOUND_PARAM_LIMIT - RESERVED_BINDS

/**
 * Run `op` over `items` in chunks small enough that each resulting query stays under D1's
 * bound-parameter cap, concatenating the rows each chunk returns. For mutations that
 * return nothing, have `op` return an empty array.
 *
 * @param {Readonly<I[]>} items The ordered inputs to partition for D1.
 * @param {(chunk: I[]) => Promise<O[]>} op The function that executes one chunk and returns result rows.
 * @returns {Promise<O[]>} The concatenated result rows in chunk order.
 */
export const inChunks = async function inChunks<I, O>(
  items: Readonly<I[]>,
  op: (chunk: I[]) => Promise<O[]>,
): Promise<O[]> {
  const chunks = Iterable.chunksOf(items, CHUNK_SIZE)
  const batches = await globalThis.Array.fromAsync(chunks, op)
  return batches.flat()
}

type SelectRows<Row> = RunnableQuery<Row[], 'sqlite'> & PromiseLike<Row[]>

/**
 * Read known chunks in one D1 batch, preserving Drizzle row decoding and chunk order.
 *
 * @param {Pick<DrizzleD1Database, 'batch'>} orm The database that owns the SELECTs.
 * @param {Readonly<I[]>} items The ordered inputs to partition for D1.
 * @param {(chunk: I[]) => SelectRows<Row>} select Build the SELECT for one chunk.
 * @returns {Promise<Row[]>} The decoded rows in statement order.
 */
export const selectInChunks = async function selectInChunks<I, Row>(
  orm: Pick<DrizzleD1Database, 'batch'>,
  items: Readonly<I[]>,
  select: (chunk: I[]) => SelectRows<Row>,
): Promise<Row[]> {
  const queries = globalThis.Array.from(Iterable.chunksOf(items, CHUNK_SIZE), select)
  if (Array.isArrayEmpty(queries)) {
    return []
  }
  const [first, ...rest] = queries
  if (Array.isArrayEmpty(rest)) {
    return first
  }
  const results = await orm.batch([first, ...rest])
  return results.flat()
}
