import { BrowserCrypto } from '@effect/platform-browser'
import { Effect } from 'effect'
import type { Crypto } from 'effect'

import { runTestEffect } from './run-effect.ts'

export const runTestCrypto = async function runTestCrypto<A, E>(
  program: Effect.Effect<A, E, Crypto.Crypto>,
): Promise<A> {
  return runTestEffect(program.pipe(Effect.provide(BrowserCrypto.layer)))
}
