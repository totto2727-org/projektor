import { NodePath } from '@effect/platform-node'
import { Effect, Path } from 'effect'

import { runTestEffect } from '#tests/run-effect.ts'

export const hostPaths = await runTestEffect(Effect.provide(Path.Path, NodePath.layer))
export const repositoryRoot = hostPaths.resolve(import.meta.dirname, '../..')
