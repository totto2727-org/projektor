import { Data, Effect } from 'effect'
import type { Schema } from 'effect'
import { assert, vi } from 'vite-plus/test'

import type { RequestServices } from '@/request.ts'

type InputSchema = Schema.Constraint & Schema.Decoder<unknown>
interface Definition {
  input: InputSchema | Readonly<InputSchema[]>
  handler: (...input: unknown[]) => Effect.Effect<unknown, unknown, RequestServices>
}
class DirectActionInvocation extends Data.TaggedError('DirectActionInvocation') {}

const definitions = vi.hoisted(() => new WeakMap<object, Definition>())
// Effront returns branded server functions only in its React server environment.
// This Node fixture records the real options by callable identity and never constructs a framework member.
vi.mock('@/effront.ts', () => ({
  EFFRONT: {
    ServerFn: {
      make: (definition: Definition) => {
        const callable = vi.fn<() => Promise<never>>().mockRejectedValue(new DirectActionInvocation())
        definitions.set(callable, definition)
        return callable
      },
    },
  },
}))

vi.mock(import('@effront/core/workers'), () => ({
  getWorkersRequestContext: () => Effect.die('Server function tests provide request services without a Workers host.'),
}))

export const registeredDefinition = (operation: object): Definition => {
  const definition = definitions.get(operation)
  assert.isDefined(definition, 'Unregistered feature ServerFn.')
  return definition
}
