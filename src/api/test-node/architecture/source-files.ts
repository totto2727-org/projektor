import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Effect, FileSystem, Path } from 'effect'
import type { PlatformError } from 'effect'

import { runTestEffect } from '#tests/run-effect.ts'

interface ArchitectureSource {
  path: string
  name: string
  text: string
}

const sourceText = new TextDecoder('utf-8', { ignoreBOM: true })

export const paths = await runTestEffect(Effect.provide(Path.Path, NodePath.layer))

export const runSourceEffect = async function runSourceEffect<A>(
  program: Effect.Effect<A, PlatformError.PlatformError, FileSystem.FileSystem>,
): Promise<A> {
  return runTestEffect(
    program.pipe(
      Effect.mapError((failure) => failure.cause ?? failure),
      Effect.provide(NodeFileSystem.layer),
    ),
  )
}

export const readSourceText = (
  path: string,
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => Effect.map(fs.readFile(path), (bytes) => sourceText.decode(bytes)))

export const sourceTree = function sourceTree(
  directory: string,
  includes: (path: string) => boolean,
): Effect.Effect<string[], PlatformError.PlatformError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const entries = yield* fs.readDirectoryEntries(directory)
    const groups = yield* Effect.forEach(entries, ({ name, type }) => {
      const path = paths.join(directory, name)
      return type === 'Directory' ? sourceTree(path, includes) : Effect.succeed(includes(path) ? [path] : [])
    })
    return groups.flat()
  })
}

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
      (file) => Effect.map(readSourceText(file.path), (text) => ({ ...file, text })),
      { concurrency: 'unbounded' },
    )
  })
  return runSourceEffect(sources)
}
