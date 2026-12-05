import type { WorkerEnvironment, WorkerExecutionContext } from 'alchemy/Cloudflare/Workers'
import type { Effect } from 'effect'
import { describe, expectTypeOf, test } from 'vite-plus/test'

import type { makeCoreHandlers } from './worker.ts'

// Type-only imports keep native Worker code out of the Node-only type regression.
type ResolveWorkspace = ReturnType<Effect.Success<typeof makeCoreHandlers>['apiResolveWorkspace']>

describe('official Core native Worker types', () => {
  test('retains concrete construction, request requirements and encoded reply types', () => {
    expectTypeOf<Effect.Success<typeof makeCoreHandlers>>().not.toBeAny()
    expectTypeOf<Effect.Services<ResolveWorkspace>>().not.toBeAny()
    expectTypeOf<Effect.Services<typeof makeCoreHandlers>>().toEqualTypeOf<never>()
    expectTypeOf<Effect.Services<ResolveWorkspace>>().toEqualTypeOf<WorkerEnvironment | WorkerExecutionContext>()
    expectTypeOf<Effect.Success<ResolveWorkspace>>().toEqualTypeOf<string>()
    expectTypeOf<Effect.Error<ResolveWorkspace>>().toEqualTypeOf<never>()
  })
})
