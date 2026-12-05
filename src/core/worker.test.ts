import type { WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import type { Effect } from 'effect'
import { describe, expectTypeOf, test } from 'vite-plus/test'

import type { CoreActor } from './authorization.ts'
import type { makeCoreHandlers } from './worker.ts'

// Type-only imports keep native Worker code out of the Node-only type regression.
type CoreHandlers = Effect.Success<typeof makeCoreHandlers>
type ResolveWorkspace = ReturnType<CoreHandlers['apiResolveWorkspace']>

describe('official Core native Worker types', () => {
  test('retains concrete construction, request requirements and encoded reply types', () => {
    expectTypeOf<Effect.Success<typeof makeCoreHandlers>>().not.toBeAny()
    expectTypeOf<Effect.Services<ResolveWorkspace>>().not.toBeAny()
    expectTypeOf<Effect.Services<typeof makeCoreHandlers>>().toEqualTypeOf<never>()
    expectTypeOf<Effect.Services<ResolveWorkspace>>().toEqualTypeOf<WorkerEnvironment>()
    expectTypeOf<Effect.Success<ResolveWorkspace>>().toEqualTypeOf<string>()
    expectTypeOf<Effect.Error<ResolveWorkspace>>().toEqualTypeOf<never>()
  })

  test('keeps distinct global, scoped and personal operation arguments and requirements', () => {
    expectTypeOf<Parameters<CoreHandlers['apiGetPlaybook']>>().toEqualTypeOf<[CoreActor, string]>()
    expectTypeOf<Parameters<CoreHandlers['apiGetIssue']>>().toEqualTypeOf<[CoreActor, string, unknown]>()
    expectTypeOf<Parameters<CoreHandlers['apiRevokeToken']>>().toEqualTypeOf<[CoreActor, string, string]>()
    expectTypeOf<Effect.Services<ReturnType<CoreHandlers['apiGetIssue']>>>().toEqualTypeOf<WorkerEnvironment>()
  })
})
