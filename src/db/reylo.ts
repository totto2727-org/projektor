import type { ParamsArg, StandardQueryV1 } from '@totto2727/reylo'
import * as QueryEffect from '@totto2727/reylo/effect'
import { Effect, Layer } from 'effect'

import { DataQueryError } from '#services/errors.ts'

// oxlint-disable-next-line unicorn/no-null -- SQLite and Cloudflare D1 require SQL NULL bindings for absent nullable parameters.
export const SQL_NULL = null

export const sqlNullable = <T>(value: T | null | undefined): T | null => value ?? SQL_NULL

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
