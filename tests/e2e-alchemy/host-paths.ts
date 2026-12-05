import { NodePath } from '@effect/platform-node'
import { Effect, Path } from 'effect'

// oxlint-disable-next-line rules/no-effect-runtime-run -- Load the synchronous host Path service once for build and browser runner configuration.
export const hostPaths = Effect.runSync(Effect.provide(Path.Path, NodePath.layer))
export const repositoryRoot = hostPaths.resolve(import.meta.dirname, '../..')
