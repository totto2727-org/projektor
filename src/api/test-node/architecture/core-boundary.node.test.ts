import { assert, describe, expect, test } from '@effect/vitest'
import { Array, Effect, FileSystem, Iterable, Option, Predicate, Result, Schema, String } from 'effect'
import * as ts from 'typescript/ast'
import { createFileSystem } from 'typescript/fs'
import { API } from 'typescript/sync'

import { paths, readSourceText, runSourceEffect, sourceTree } from './source-files.ts'

const ROOT = paths.resolve(import.meta.dirname, '../../../..')
const SOURCE = paths.join(ROOT, 'src')
const TEST_SUPPORT = paths.join(ROOT, 'tests')
const ENTRYPOINTS = [
  'src/api/worker.ts',
  'src/web/worker.ts',
  'src/web/effect-ui/entry.server.ts',
  'src/web/effect-ui/entry.client.ts',
]
const PackageManifestSchema = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    imports: Schema.Record(Schema.String, Schema.String),
    exports: Schema.Record(Schema.String, Schema.String),
  }),
)
const decodePackageManifest = Schema.decodeResult(PackageManifestSchema)
const manifestText = await runSourceEffect(readSourceText(paths.join(ROOT, 'package.json')))
const packageDefinition = Result.getOrThrow(decodePackageManifest(manifestText))
const packageImports = packageDefinition.imports
const STORAGE_CAPABILITIES = new Set(['DB', 'KV', 'R2'])

const isApplicationSource = (path: string): boolean => /\.tsx?$/u.test(path) && !/\.(?:test|d)\.tsx?$/u.test(path)

type ModuleInfo = Readonly<{
  imports: string[]
  capabilities: string[]
}>

const collectStaticImports = function collectStaticImports(node: ts.Node, imports: string[]): void {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    const clause = node.importClause
    const named = clause?.namedBindings
    const hasValue =
      !clause ||
      (clause.phaseModifier !== ts.SyntaxKind.TypeKeyword &&
        (Boolean(clause.name) ||
          !named ||
          ts.isNamespaceImport(named) ||
          Array.isReadonlyArrayEmpty(named.elements) ||
          named.elements.some((element) => !element.isTypeOnly)))
    if (hasValue) {
      imports.push(node.moduleSpecifier.text)
    }
  }
  if (
    ts.isExportDeclaration(node) &&
    !node.isTypeOnly &&
    node.moduleSpecifier &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    const clause = node.exportClause
    if (!clause || !ts.isNamedExports(clause) || clause.elements.some((element) => !element.isTypeOnly)) {
      imports.push(node.moduleSpecifier.text)
    }
  }
}

const collectStorageCapabilities = function collectStorageCapabilities(node: ts.Node, capabilities: string[]): void {
  if (ts.isPropertyAccessExpression(node) && STORAGE_CAPABILITIES.has(node.name.text)) {
    capabilities.push(`direct .${node.name.text} capability`)
  }
  if (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteral(node.argumentExpression) &&
    STORAGE_CAPABILITIES.has(node.argumentExpression.text)
  ) {
    capabilities.push(`direct [${node.argumentExpression.text}] capability`)
  }
  if (ts.isBindingElement(node)) {
    const key = node.propertyName ?? node.name
    if (key && (ts.isIdentifier(key) || ts.isStringLiteral(key)) && STORAGE_CAPABILITIES.has(key.text)) {
      capabilities.push(`destructured ${key.text} capability`)
    }
  }
}

const analyze = function analyze(sources: Readonly<Record<string, string>>): Map<string, ModuleInfo> {
  const configFile = paths.join(ROOT, 'tsconfig.core-boundary.json')
  const config = JSON.stringify({
    compilerOptions: { target: 'esnext', noLib: true, noResolve: true, types: [], jsx: 'preserve' },
    files: Object.keys(sources),
  })
  const api = new API()
  try {
    const project = api
      .createSnapshot({
        fileSystem: createFileSystem(Object.entries({ ...sources, [configFile]: config })),
        openProjects: [configFile],
      })
      .getProjects()
      .at(0)
    if (!project) {
      assert.fail('Could not parse the Core boundary source graph.')
    }
    const graph = new Map<string, ModuleInfo>()
    Iterable.forEach(Object.keys(sources), (path) => {
      const source = project.program.getSourceFile(path)
      if (!source) {
        assert.fail(`Could not parse ${path}`)
      }
      const imports: string[] = []
      const capabilities: string[] = []
      const visit = (node: ts.Node): void => {
        collectStaticImports(node, imports)
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          const argument = node.arguments.at(0)
          if (argument && ts.isStringLiteral(argument)) {
            imports.push(argument.text)
          } else {
            capabilities.push('non-literal dynamic import prevents static boundary verification')
          }
        }
        collectStorageCapabilities(node, capabilities)
        node.forEachChild(visit)
      }
      visit(source)
      graph.set(paths.normalize(path), { imports, capabilities })
    })
    return graph
  } finally {
    api.close()
  }
}

const moduleTarget = function moduleTarget(from: string, specifier: string): string | undefined {
  if (specifier.startsWith('.')) {
    return paths.resolve(paths.dirname(from), specifier)
  }
  if (specifier.startsWith('@/')) {
    return paths.join(SOURCE, 'web', specifier.slice(2))
  }
  if (specifier === packageDefinition.name || specifier.startsWith(`${packageDefinition.name}/`)) {
    const key = specifier === packageDefinition.name ? '.' : `.${specifier.slice(packageDefinition.name.length)}`
    const exported = packageDefinition.exports[key]
    if (!exported) {
      assert.fail(`Unresolved self-reference ${specifier} from ${paths.relative(ROOT, from)}`)
    }
    return paths.resolve(ROOT, exported)
  }
  if (specifier.startsWith('#')) {
    const exact = packageImports[specifier]
    if (exact) {
      return paths.resolve(ROOT, exact)
    }
    const match = Iterable.findFirst(Object.entries(packageImports), ([pattern, replacement]) => {
      const wildcard = pattern.indexOf('*')
      const NO_WILDCARD = -1
      if (wildcard === NO_WILDCARD) {
        return Option.none()
      }
      const prefix = pattern.slice(0, wildcard)
      const suffix = pattern.slice(wildcard + 1)
      if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
        const capture = specifier.slice(prefix.length, suffix ? -suffix.length : undefined)
        return Option.some(paths.resolve(ROOT, replacement.replace('*', capture)))
      }
      return Option.none()
    })
    return Option.getOrUndefined(match)
  }
  return undefined
}

const resolveModule = Effect.fn('coreBoundary.resolveModule')(function* (
  from: string,
  specifier: string,
  graph: ReadonlyMap<string, ModuleInfo>,
): Effect.fn.Return<Option.Option<string>, never, FileSystem.FileSystem> {
  const target = moduleTarget(from, specifier)
  if (Predicate.isNullish(target) || String.isEmpty(target)) {
    return Option.none()
  }
  if (/\.(?:css|json|png|sql|svg|webp|woff2)$/u.test(target)) {
    const fs = yield* FileSystem.FileSystem
    if (yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false))) {
      return Option.none()
    }
  }
  const candidates = [
    target,
    `${target}.ts`,
    `${target}.tsx`,
    paths.join(target, 'index.ts'),
    paths.join(target, 'index.tsx'),
  ]
  const found = candidates.find((candidate) => graph.has(candidate))
  if (Predicate.isNullish(found) || String.isEmpty(found)) {
    assert.fail(`Unresolved application import ${specifier} from ${paths.relative(ROOT, from)}`)
  }
  return Option.some(found)
})

const violations = Effect.fn('coreBoundary.violations')(function* (
  graph: ReadonlyMap<string, ModuleInfo>,
  entrypoints: string[],
): Effect.fn.Return<string[], never, FileSystem.FileSystem> {
  const failures: string[] = []
  const visited = new Set<string>()
  const walk = Effect.fn('coreBoundary.walk')(function* (
    path: string,
    chain: string[],
  ): Effect.fn.Return<void, never, FileSystem.FileSystem> {
    if (visited.has(path)) {
      return
    }
    visited.add(path)
    const info = graph.get(path)
    if (!info) {
      assert.fail(`Missing application entrypoint ${path}`)
    }
    const localPath = paths.relative(ROOT, path)
    const next = [...chain, localPath]
    if (localPath.startsWith('tests/')) {
      failures.push(`${next.join(' -> ')}: test support reached from a public adapter`)
      return
    }
    if (/^src\/(?:services|db|plugins|plugin-sdk)\//u.test(localPath)) {
      failures.push(`${next.join(' -> ')}: Core implementation reached from a public adapter`)
      return
    }
    Iterable.forEach(info.capabilities, (capability) => {
      failures.push(`${next.join(' -> ')}: ${capability}`)
    })
    yield* Effect.forEach(
      info.imports,
      (specifier) =>
        Effect.gen(function* () {
          if (/^(?:hono(?:\/|$)|@effront\/)/u.test(specifier)) {
            failures.push(
              `${next.join(' -> ')} -> ${specifier}: retired HTTP or UI framework imported by a public adapter`,
            )
            return
          }
          if (/^(?:@totto2727\/reylo(?:\/|$)|node:sqlite$)/u.test(specifier)) {
            failures.push(`${next.join(' -> ')} -> ${specifier}: database runtime imported by a public adapter`)
            return
          }
          const dependency = yield* resolveModule(path, specifier, graph)
          if (Option.isSome(dependency)) {
            yield* walk(dependency.value, next)
          }
        }),
      { discard: true },
    )
  })
  yield* Effect.forEach(entrypoints, (entrypoint) => walk(paths.resolve(ROOT, entrypoint), []), { discard: true })
  return failures
})

const reverseViolations = Effect.fn('coreBoundary.reverseViolations')(function* (
  graph: ReadonlyMap<string, ModuleInfo>,
): Effect.fn.Return<string[], never, FileSystem.FileSystem> {
  const failures: string[] = []
  yield* Effect.forEach(
    graph,
    ([path, info]) =>
      Effect.gen(function* () {
        const localPath = paths.relative(ROOT, path)
        if (!/^src\/(?:core|contracts|services|db|plugins|plugin-sdk)\//u.test(localPath)) {
          return
        }
        yield* Effect.forEach(
          info.imports,
          (specifier) =>
            Effect.gen(function* () {
              const dependency = yield* resolveModule(path, specifier, graph)
              if (Option.isSome(dependency) && /^src\/(?:api|web)\//u.test(paths.relative(ROOT, dependency.value))) {
                failures.push(
                  `${localPath} -> ${paths.relative(ROOT, dependency.value)}: shared implementation depends on a public adapter`,
                )
              }
            }),
          { discard: true },
        )
      }),
    { discard: true },
  )
  return failures
})

const fixtureViolations = async (text: string): Promise<string[]> => {
  const entry = paths.join(SOURCE, 'api', 'boundary-fixture.ts')
  const barrel = paths.join(SOURCE, 'core', 'boundary-fixture.ts')
  const domain = paths.join(SOURCE, 'services', 'boundary-fixture.ts')
  const graph = analyze({
    [entry]: text,
    [barrel]: "export { query } from '../services/boundary-fixture'",
    [domain]: 'export const query = () => undefined',
    [paths.join(TEST_SUPPORT, 'boundary-fixture.ts')]: 'export const fixture = () => undefined',
  })
  return runSourceEffect(violations(graph, [entry]))
}

describe('private Core ownership', () => {
  test('native API and Web graphs cannot reach storage, domain implementations or retired frameworks', async () => {
    const failures = await runSourceEffect(
      Effect.gen(function* () {
        const trees = yield* Effect.forEach([SOURCE, TEST_SUPPORT], (root) => sourceTree(root, isApplicationSource))
        const sources = Object.fromEntries(
          yield* Effect.forEach(
            trees.flat(),
            (path) => Effect.map(readSourceText(path), (text) => [path, text] as const),
            {
              concurrency: 'unbounded',
            },
          ),
        )
        const graph = analyze(sources)
        const forward = yield* violations(graph, ENTRYPOINTS)
        const reverse = yield* reverseViolations(graph)
        return [...forward, ...reverse]
      }),
    )

    expect(failures).toStrictEqual([])
  })

  test.each([
    "import type { query } from '../core/boundary-fixture'",
    "import { type query } from '../core/boundary-fixture'",
  ])('checks the public boundary for %s', async (source) => {
    await expect(fixtureViolations(source)).resolves.toStrictEqual([])
  })

  test.each([
    "import { query } from '../core/boundary-fixture'",
    "import * as domain from '../core/boundary-fixture'",
    "import domain from '../core/boundary-fixture'",
    "import '../core/boundary-fixture'",
    "void import('../core/boundary-fixture')",
    "import { Hono } from 'hono'",
    "import * as legacy from '@effront/core'",
    "void env['DB']",
    'const { DB: database } = env',
    'const { R2 } = env',
    'void env.KV.get("key")',
  ])('checks the public boundary for %s', async (source) => {
    await expect(fixtureViolations(source)).resolves.toHaveLength(1)
  })

  test("export { query } from '../core/boundary-fixture'", async () => {
    await expect(fixtureViolations("export { query } from '../core/boundary-fixture'")).resolves.toStrictEqual([
      'src/api/boundary-fixture.ts -> src/core/boundary-fixture.ts -> src/services/boundary-fixture.ts: Core implementation reached from a public adapter',
    ])
  })

  test('void env.DB.prepare("SELECT 1")', async () => {
    await expect(fixtureViolations('void env.DB.prepare("SELECT 1")')).resolves.toStrictEqual([
      'src/api/boundary-fixture.ts: direct .DB capability',
    ])
  })

  test('accepts an existing asset without treating a missing asset as an external module', async () => {
    await expect(fixtureViolations("import '../../package.json'")).resolves.toStrictEqual([])
    await expect(fixtureViolations("import '../missing-boundary-fixture.json'")).rejects.toThrow(
      'Unresolved application import ../missing-boundary-fixture.json from src/api/boundary-fixture.ts',
    )
  })
})

describe('private Core package and test dependencies', () => {
  test('resolves test helpers without admitting them to the public graph', async () => {
    await expect(fixtureViolations("import '#tests/boundary-fixture.ts'")).resolves.toStrictEqual([
      'src/api/boundary-fixture.ts -> tests/boundary-fixture.ts: test support reached from a public adapter',
    ])
    await expect(fixtureViolations("import '#tests/missing-boundary-fixture.ts'")).rejects.toThrow(
      'Unresolved application import #tests/missing-boundary-fixture.ts from src/api/boundary-fixture.ts',
    )
  })

  test('rejects shared runtime dependencies on adapters without rejecting shared type references', async () => {
    const adapter = paths.join(SOURCE, 'web', 'boundary-fixture.ts')
    const shared = paths.join(SOURCE, 'contracts', 'boundary-fixture.ts')
    const inspect = async (text: string): Promise<string[]> => {
      const graph = analyze({
        [adapter]: 'export const value = 1',
        [shared]: text,
      })
      return runSourceEffect(reverseViolations(graph))
    }

    await expect(inspect("import type { value } from '../web/boundary-fixture'")).resolves.toStrictEqual([])
    await expect(inspect("export { value } from '../web/boundary-fixture'")).resolves.toStrictEqual([
      'src/contracts/boundary-fixture.ts -> src/web/boundary-fixture.ts: shared implementation depends on a public adapter',
    ])
    await expect(inspect("void import('../web/boundary-fixture')")).resolves.toHaveLength(1)
  })

  test('follows the package self-reference used by the native client prebundle', async () => {
    const entry = paths.join(SOURCE, 'api', 'boundary-fixture.ts')
    const client = paths.join(SOURCE, 'core', 'client.ts')
    const domain = paths.join(SOURCE, 'services', 'boundary-fixture.ts')
    const graph = analyze({
      [entry]: "import { query } from 'projektor/core-client'",
      [client]: "export { query } from '../services/boundary-fixture'",
      [domain]: 'export const query = () => undefined',
    })

    await expect(runSourceEffect(violations(graph, [entry]))).resolves.toStrictEqual([
      'src/api/boundary-fixture.ts -> src/core/client.ts -> src/services/boundary-fixture.ts: Core implementation reached from a public adapter',
    ])
  })
})
