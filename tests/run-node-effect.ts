import { NodeServices } from '@effect/platform-node'
import { Effect } from 'effect'
import type { Layer } from 'effect'

import { runTestEffect } from './run-effect.ts'
import type { TestPlatformServices } from './run-effect.ts'

type NodeTestServices = TestPlatformServices | Layer.Success<typeof NodeServices.layer>

export const runNodeTestEffect = async <A, E>(
  program: Effect.Effect<A, E, NodeTestServices>,
  options?: Effect.RunOptions,
): Promise<A> =>
  // oxlint-disable-next-line rules/no-effect-provide -- Only Node-hosted tests and host-side build fixtures need Node platform services.
  runTestEffect(Effect.provide(program, NodeServices.layer), options)
