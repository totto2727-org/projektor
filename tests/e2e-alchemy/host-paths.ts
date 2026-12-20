import { Path } from 'effect'

import { runNodeTestEffect } from '#tests/run-node-effect.ts'

export const hostPaths = await runNodeTestEffect(Path.Path)
export const repositoryRoot = hostPaths.resolve(import.meta.dirname, '../..')
