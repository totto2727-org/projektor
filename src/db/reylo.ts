import type { ParamsArg, StandardQueryV1 } from '@totto2727/reylo'
import * as QueryEffect from '@totto2727/reylo/effect'
import { Array, Effect, Layer, Predicate } from 'effect'

import { DataQueryError } from '#services/errors.ts'

// oxlint-disable-next-line unicorn/no-null -- SQLite and Cloudflare D1 require SQL NULL bindings for absent nullable parameters.
export const SQL_NULL = null

export const sqlNullable = <T>(value: T | null | undefined): T | null => value ?? SQL_NULL

export type SqlPredicate = Readonly<{
  sql: string
  params: unknown[]
}>

export const andPredicates = (...predicates: (SqlPredicate | undefined)[]): SqlPredicate | undefined => {
  const present = predicates.filter((predicate) => Predicate.isNotNullish(predicate))
  if (Array.isArrayEmpty(present)) {
    return undefined
  }
  return {
    params: present.flatMap((predicate) => predicate.params),
    sql: present.map((predicate) => `(${predicate.sql})`).join(' AND '),
  }
}

export const orPredicates = (...predicates: (SqlPredicate | undefined)[]): SqlPredicate | undefined => {
  const present = predicates.filter((predicate) => Predicate.isNotNullish(predicate))
  if (Array.isArrayEmpty(present)) {
    return undefined
  }
  return {
    params: present.flatMap((predicate) => predicate.params),
    sql: present.map((predicate) => `(${predicate.sql})`).join(' OR '),
  }
}

export const d1QueryExecutorLayer = (db: D1Database): Layer.Layer<QueryEffect.QueryExecutor> =>
  Layer.succeed(
    QueryEffect.QueryExecutor,
    QueryEffect.QueryExecutor.of({
      dialect: 'sqlite',
      execute: (statement) =>
        Effect.tryPromise({
          catch: (cause) => new QueryEffect.QueryExecutionError({ cause }),
          try: async () => {
            const result = await db
              .prepare(statement.text)
              .bind(...statement.values)
              .all()
            return result.results
          },
        }),
    }),
  )

export const prepareD1Statement = <Input, Output>(
  db: D1Database,
  query: StandardQueryV1<Input, Output, 'sqlite'>,
  ...input: ParamsArg<NoInfer<Input>>
): Effect.Effect<D1PreparedStatement, QueryEffect.QueryPreparationError> =>
  QueryEffect.prepare(query, ...input).pipe(
    Effect.map((statement) => db.prepare(statement.text).bind(...statement.values)),
  )

export const executeD1Batch = (
  db: D1Database,
  operation: string,
  statements: D1PreparedStatement[],
): Effect.Effect<D1Result[], DataQueryError> =>
  Effect.tryPromise({
    catch: (cause) => new DataQueryError({ cause, operation }),
    try: async () => db.batch([...statements]),
  })

const toPlainRow = <Row>(row: Row): Row => ({ ...row })

export const runDynamicD1All = <Row>(
  db: D1Database,
  operation: string,
  statement: SqlPredicate,
): Effect.Effect<Row[], DataQueryError> =>
  Effect.tryPromise({
    catch: (cause) => new DataQueryError({ cause, operation }),
    try: async () => {
      const result = await db
        .prepare(statement.sql)
        .bind(...statement.params)
        .all<Row>()
      return result.results.map((row) => toPlainRow(row))
    },
  })

export const runDynamicD1First = <Row>(
  db: D1Database,
  operation: string,
  statement: SqlPredicate,
): Effect.Effect<Row | undefined, DataQueryError> =>
  Effect.tryPromise({
    catch: (cause) => new DataQueryError({ cause, operation }),
    try: async () => {
      const row = await db
        .prepare(statement.sql)
        .bind(...statement.params)
        .first<Row>()
      return row === SQL_NULL ? undefined : toPlainRow(row)
    },
  })

export const buildUpdateSet = (entries: [column: string, value: unknown][]): SqlPredicate | undefined => {
  const present = entries.filter(([, value]) => value === SQL_NULL || Predicate.isNotNullish(value))
  return Array.isArrayEmpty(present)
    ? undefined
    : {
        params: present.map(([, value]) => value),
        sql: present.map(([column]) => `${column} = ?`).join(', '),
      }
}

export const prepareDynamicD1Statement = (db: D1Database, statement: SqlPredicate): D1PreparedStatement =>
  db.prepare(statement.sql).bind(...statement.params)

export const runDynamicD1Run = (
  db: D1Database,
  operation: string,
  statement: SqlPredicate,
): Effect.Effect<D1Result, DataQueryError> =>
  Effect.tryPromise({
    catch: (cause) => new DataQueryError({ cause, operation }),
    try: async () =>
      db
        .prepare(statement.sql)
        .bind(...statement.params)
        .run(),
  })

export type D1QueryRunner = Readonly<{
  batch: (operation: string, statements: D1PreparedStatement[]) => Effect.Effect<D1Result[], DataQueryError>
  prepare: <Input, Output>(
    query: StandardQueryV1<Input, Output, 'sqlite'>,
    ...input: ParamsArg<NoInfer<Input>>
  ) => Effect.Effect<D1PreparedStatement, QueryEffect.QueryPreparationError>
  run: <Input, Output>(
    operation: string,
    query: StandardQueryV1<Input, Output, 'sqlite'>,
    ...input: ParamsArg<NoInfer<Input>>
  ) => Effect.Effect<Output, DataQueryError>
}>

export const d1Queries = (db: D1Database): D1QueryRunner => {
  const executorLayer = d1QueryExecutorLayer(db)
  return {
    batch: (operation, statements) => executeD1Batch(db, operation, statements),
    prepare: (query, ...input) => prepareD1Statement(db, query, ...input),
    run: (operation, query, ...input) =>
      QueryEffect.run(query, ...input).pipe(
        Effect.mapError((failure) => new DataQueryError({ cause: failure.cause, operation })),
        // oxlint-disable-next-line rules/no-effect-provide -- Bind the request-scoped D1Database to Reylo's QueryExecutor at the single storage boundary.
        Effect.provide(executorLayer),
      ),
  }
}

export type D1CommandRunner = Readonly<{
  batch: (statements: D1PreparedStatement[]) => Effect.Effect<D1Result[]>
  prepare: <Input, Output>(
    query: StandardQueryV1<Input, Output, 'sqlite'>,
    ...input: ParamsArg<NoInfer<Input>>
  ) => Effect.Effect<D1PreparedStatement>
  run: <Input, Output>(
    query: StandardQueryV1<Input, Output, 'sqlite'>,
    ...input: ParamsArg<NoInfer<Input>>
  ) => Effect.Effect<Output>
  runDynamic: (statement: SqlPredicate) => Effect.Effect<D1Result>
  runDynamicAll: <Row>(statement: SqlPredicate) => Effect.Effect<Row[]>
  runDynamicFirst: <Row>(statement: SqlPredicate) => Effect.Effect<Row | undefined>
}>

export const d1Commands = (db: D1Database): D1CommandRunner => {
  const executorLayer = d1QueryExecutorLayer(db)
  return {
    batch: (statements) => Effect.promise(async () => db.batch([...statements])),
    prepare: (query, ...input) => prepareD1Statement(db, query, ...input).pipe(Effect.orDie),
    run: (query, ...input) =>
      QueryEffect.run(query, ...input).pipe(
        Effect.mapError((failure) => failure.cause),
        Effect.orDie,
        // oxlint-disable-next-line rules/no-effect-provide -- Bind the request-scoped D1Database to Reylo's QueryExecutor at the single storage boundary.
        Effect.provide(executorLayer),
      ),
    runDynamic: (statement) =>
      Effect.promise(async () =>
        db
          .prepare(statement.sql)
          .bind(...statement.params)
          .run(),
      ),
    runDynamicAll: <Row>(statement: SqlPredicate) =>
      Effect.promise(async () => {
        const result = await db
          .prepare(statement.sql)
          .bind(...statement.params)
          .all<Row>()
        return result.results.map((row) => toPlainRow(row))
      }),
    runDynamicFirst: <Row>(statement: SqlPredicate) =>
      Effect.promise(async () => {
        const row = await db
          .prepare(statement.sql)
          .bind(...statement.params)
          .first<Row>()
        return row === SQL_NULL ? undefined : toPlainRow(row)
      }),
  }
}

type StandardDecodeRow<Q> = Q extends { decode: (rows: infer Rows) => unknown }
  ? Rows extends Iterable<infer Row>
    ? Row
    : never
  : never

export const runD1Query = async <Input, Output>(
  db: D1Database,
  query: StandardQueryV1<Input, Output, 'sqlite'>,
  ...input: ParamsArg<NoInfer<Input>>
): Promise<Output> => {
  const standard = query['~standard'].query
  const [params] = input
  const values = standard.encode(params)
  const rows = await db
    .prepare(standard.text)
    .bind(...values)
    .raw<StandardDecodeRow<typeof standard>>()
  return standard.decode(rows)
}
