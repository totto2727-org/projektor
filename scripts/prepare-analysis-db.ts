import { NodeRuntime, NodeServices } from '@effect/platform-node'
import tooling from '@totto2727/reylo-sqlite/tooling'
import { Array, Data, Effect, FileSystem, Match, Path } from 'effect'
import type { PlatformError } from 'effect'
import { ChildProcess } from 'effect/process'
import type { ChildProcessSpawner } from 'effect/process'

class PrepareAnalysisDbError extends Data.TaggedError('PrepareAnalysisDbError')<Readonly<{ message: string }>> {}

const SUCCESS_EXIT_CODE = 0
const MINUTES_PER_HOUR = 60
const TIME_PART_WIDTH = 2
const PROJECT_HANDLE = 'projektor-prepare'

const collectSqlFiles = (
  directory: string,
): Effect.Effect<string[], PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const entries = yield* fs.readDirectoryEntries(directory)
    const nested = yield* Effect.forEach(entries, ({ name, type }) => {
      const fullPath = paths.join(directory, name)
      if (type === 'Directory') {
        return collectSqlFiles(fullPath)
      }
      return Effect.succeed(type === 'File' && name.endsWith('.sql') ? [fullPath] : [])
    })
    return nested.flat().toSorted()
  })

const emitSqlDeclarations = (
  root: string,
  typesRoot: string,
): Effect.Effect<void, PlatformError.PlatformError | PrepareAnalysisDbError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const sqlFiles = yield* collectSqlFiles(paths.join(root, 'src'))
    yield* fs.remove(typesRoot, { force: true, recursive: true })
    if (Array.isArrayEmpty(sqlFiles)) {
      return
    }
    const handlers = tooling.mapperHandlers()
    yield* Effect.tryPromise({
      catch: (cause) => new PrepareAnalysisDbError({ message: `Failed to open Reylo project: ${String(cause)}` }),
      try: async () => {
        await handlers.openProject({
          configFileName: paths.join(root, 'tsconfig.reylo.json'),
          currentDirectory: root,
          projectHandle: PROJECT_HANDLE,
        })
      },
    })
    yield* Effect.ensuring(
      Effect.forEach(sqlFiles, (fileName) =>
        Effect.gen(function* () {
          const content = yield* fs.readFileString(fileName)
          const output = yield* Effect.tryPromise({
            catch: (cause) =>
              new PrepareAnalysisDbError({ message: `Failed to analyze ${fileName}: ${String(cause)}` }),
            try: async () => handlers.transform({ content, fileName, projectHandle: PROJECT_HANDLE }),
          })
          if (Array.isReadonlyArrayNonEmpty(output.diagnostics)) {
            const messages = output.diagnostics.map(({ messageText }) => messageText).join('; ')
            yield* new PrepareAnalysisDbError({ message: `SQL analysis failed for ${fileName}: ${messages}` })
          }
          const relativePath = paths.relative(root, fileName)
          const declarationPath = paths.join(typesRoot, relativePath.replace(/\.sql$/u, '.d.sql.ts'))
          yield* fs.makeDirectory(paths.dirname(declarationPath), { recursive: true })
          yield* fs.writeFileString(declarationPath, output.text)
        }),
      ),
      Effect.promise(async () => {
        await handlers.closeProject({ projectHandle: PROJECT_HANDLE })
        await tooling.releaseConnections()
      }),
    )
  })

const deployStagedMigrations = (
  root: string,
  staging: string,
  database: string,
): Effect.Effect<
  void,
  PlatformError.PlatformError | PrepareAnalysisDbError,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const paths = yield* Path.Path
      const migrationsSource = paths.join(root, 'migrations')
      const stagedMigrations = paths.join(staging, 'migrations')
      const configPath = paths.join(staging, 'reylo-migrate.yaml')

      yield* fs.makeDirectory(stagedMigrations, { recursive: true })
      const entries = yield* fs.readDirectory(migrationsSource)
      const files = entries.filter((name) => name.endsWith('.sql')).toSorted()

      yield* Effect.forEach(files, (filename, index) => {
        const hours = String(Math.floor(index / MINUTES_PER_HOUR)).padStart(TIME_PART_WIDTH, '0')
        const minutes = String(index % MINUTES_PER_HOUR).padStart(TIME_PART_WIDTH, '0')
        const timestamp = `20260101${hours}${minutes}00`
        return fs.copyFile(
          paths.join(migrationsSource, filename),
          paths.join(stagedMigrations, `${timestamp}_${filename}`),
        )
      })

      const relativeDatabase = paths.relative(staging, database)
      yield* fs.writeFileString(configPath, `direct_url: file:${relativeDatabase}\ndir: .\n`)

      const child = yield* ChildProcess.make(
        process.execPath,
        [paths.join(root, 'node_modules/reylo/src/cli.js'), 'migrate', 'deploy', '--url', `file:${relativeDatabase}`],
        {
          cwd: staging,
          env: { REYLO_CONFIG: configPath },
          extendEnv: true,
          shell: false,
          stderr: 'inherit',
          stdout: 'inherit',
        },
      )
      const status = yield* child.exitStatus
      yield* Match.value(status).pipe(
        Match.tagsExhaustive({
          Exited: ({ code }) =>
            code === SUCCESS_EXIT_CODE
              ? Effect.void
              : Effect.fail(new PrepareAnalysisDbError({ message: `Reylo Migrate exited with code ${code}` })),
          Signaled: ({ signal }) =>
            Effect.fail(new PrepareAnalysisDbError({ message: `Reylo Migrate terminated by ${signal}` })),
        }),
      )
    }),
  )

const run = Effect.scoped(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const paths = yield* Path.Path
    const root = paths.resolve(import.meta.dirname, '..')
    const output = paths.join(root, '.reylo')
    yield* fs.makeDirectory(output, { recursive: true })
    const staging = yield* fs.makeTempDirectoryScoped({ directory: output, prefix: 'analysis-' })
    const database = paths.join(staging, 'analysis.sqlite')

    yield* deployStagedMigrations(root, staging, database)
    yield* fs.rename(database, paths.join(output, 'analysis.sqlite'))
    yield* emitSqlDeclarations(root, paths.join(output, 'types'))
  }),
)

NodeRuntime.runMain(Effect.provide(run, NodeServices.layer))
