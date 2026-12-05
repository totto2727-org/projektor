import { describe, expectTypeOf, test } from 'vite-plus/test'

import type worker from './worker.ts'

describe('covers Web Worker request handling', () => {
  test('returns a native Response from a native Request and validates unknown bindings', () => {
    expectTypeOf<typeof worker.fetch>().toEqualTypeOf<(request: Request, env: unknown) => Promise<Response>>()
  })
})
