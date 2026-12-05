import { Schema, Function, Effect, Iterable } from 'effect'
import { vi } from 'vite-plus/test'
import type { Mock } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'
import { registeredDefinition } from '#tests/server-function-registration.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'

import { issueActionResources, issueDataFixture } from './data-fixture.ts'

const databases: ReturnType<typeof issueDataFixture>[] = []

/*
 * Capture the framework's schema boundary while exercising migrated D1, real development
 * authentication, shared domain authorization and direct command side effects.
 */
const decodeActionInput = Function.memoize(Schema.decodeUnknownEffect<Schema.Decoder<unknown>>)
const actionTuple = Function.memoize(Schema.Tuple<Readonly<Schema.Decoder<unknown>[]>>)
const decodeActionTuple = Function.memoize(Schema.decodeUnknownEffect<ReturnType<typeof actionTuple>>)
export const fixture = function fixture(options: { origin?: string } = {}): {
  invoke: (action: object, input: unknown) => Promise<unknown>
  invalidated: Mock<() => void>
  database: ReturnType<typeof issueDataFixture>
  r2: R2Bucket
} {
  const database = issueDataFixture()
  databases.push(database)
  const invalidated = vi.fn<() => void>()
  const { environment, r2 } = issueActionResources(database.db)
  const invoke = async function invoke(action: object, input: unknown): Promise<unknown> {
    const definition = registeredDefinition(action)
    const args = Schema.isSchema(definition.input)
      ? [await runTestEffect(decodeActionInput(definition.input)(input))]
      : await runTestEffect(decodeActionTuple(actionTuple(definition.input))(input))
    const request = new Request('https://front.test/_effront/query', {
      method: 'POST',
      headers: {
        origin: options.origin ?? 'https://front.test',
      },
    })
    const services = await runTestEffect(makeRequestServices(request, environment()))
    const invalidate = services.invalidate.pipe(Effect.tap(() => Effect.sync(invalidated)))
    return runTestEffect(
      definition.handler(...args).pipe(
        Effect.provideService(RequestServices, {
          ...services,
          invalidate,
        }),
      ),
    )
  }
  return { invoke, invalidated, database, r2 }
}

export const resetFixture = (): void => {
  Iterable.forEach(databases, (database) => {
    database.close()
  })
  databases.length = 0
}
