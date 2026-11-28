import { Effect, Function, Iterable, Schema } from 'effect'
import { assert } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'
import { registeredDefinition } from '#tests/server-function-registration.ts'
import { RequestServices } from '@/request.ts'

import { createWikiActionEnvironment } from './action-environment.ts'
import type { WikiActionDatabase, WikiActionOptions } from './action-environment.ts'

const decodeActionInput = Function.memoize(Schema.decodeUnknownEffect<Schema.Decoder<unknown>>)
const databases: WikiActionDatabase[] = []
type WikiFixture = Pick<Awaited<ReturnType<typeof createWikiActionEnvironment>>, 'resources' | 'invalidate'> & {
  sqlite: WikiActionDatabase['sqlite']
  run: (operation: object, input: unknown) => Promise<unknown>
}
export const fixture = async function fixture(options: WikiActionOptions = {}): Promise<WikiFixture> {
  const { database, invalidate, resources, services } = await createWikiActionEnvironment(databases, options)
  const run = async function run(operation: object, input: unknown): Promise<unknown> {
    const definition = registeredDefinition(operation)
    assert(Schema.isSchema(definition.input), 'Wiki actions use one input schema.')
    return runTestEffect(
      decodeActionInput(definition.input)(input).pipe(
        Effect.flatMap((value) => definition.handler(value)),
        Effect.provideService(RequestServices, services),
      ),
    )
  }
  return { run, invalidate, sqlite: database.sqlite, resources }
}
export const closeDatabases = (): void => {
  Iterable.forEach(databases, (database) => {
    database.close()
  })
  databases.length = 0
}
