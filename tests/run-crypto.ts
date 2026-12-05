import { BrowserCrypto } from '@effect/platform-browser'
import { Effect } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { runTestEffect } from './run-effect.ts'

export const runTestCrypto = async function runTestCrypto<A, E>(
  program: Effect.Effect<A, E, SecureRandom.SecureRandom>,
): Promise<A> {
  return runTestEffect(program.pipe(Effect.provide(BrowserCrypto.layerSecureRandom)))
}
