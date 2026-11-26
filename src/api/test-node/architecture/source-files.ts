import { NodeServices } from '@effect/platform-node'
import { Effect, FileSystem, Path } from 'effect'

import { runTestEffect } from '#tests/run-effect.ts'

interface ArchitectureSource {
  path: string
  name: string
  text: string
}

const sourceText = new TextDecoder('utf-8', { ignoreBOM: true })

/**
 * Snapshot the immediate TypeScript roots before interpreting them as text or a compiler program.
 *
 * @param {string[]} directories Directories relative to the project source root, in discovery order.
 * @param {{ includeDeclarations: boolean }} options Whether declaration files belong to this check.
 * @returns {Promise<ArchitectureSource[]>} The file names, native paths and current source text.
 */
export const readArchitectureSources = async function readArchitectureSources(
  directories: string[],
  options: { includeDeclarations: boolean },
): Promise<ArchitectureSource[]> {
  const sources = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const sourceRoot = paths.join(import.meta.dirname, '../../..')
    const groups = yield* Effect.forEach(
      directories.map((directory) => paths.join(sourceRoot, directory)),
      (directory) =>
        Effect.map(fs.readDirectory(directory), (names) =>
          names
            .filter((name) => name.endsWith('.ts') && (options.includeDeclarations || !name.endsWith('.d.ts')))
            .map((name) => ({ name, path: paths.join(directory, name) })),
        ),
    )
    return yield* Effect.forEach(
      groups.flat(),
      (file) => Effect.map(fs.readFile(file.path), (bytes) => ({ ...file, text: sourceText.decode(bytes) })),
      { concurrency: 'unbounded' },
    )
  })
  return runTestEffect(
    sources.pipe(
      Effect.mapError((failure) => failure.cause ?? failure),
      Effect.provide(NodeServices.layer),
    ),
  )
}
