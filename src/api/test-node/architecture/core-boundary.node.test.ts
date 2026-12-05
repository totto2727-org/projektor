// oxlint-disable-next-line rules/no-node-imports -- Walk the actual TS and TSX sources and check referenced assets on disk during synchronous module resolution.
import { existsSync, promises as fs } from 'node:fs'
// oxlint-disable-next-line rules/no-node-imports -- Resolve imports against the source tree and report each violation as a chain of repository-relative paths.
import nodePath from 'node:path'

import { Array, String, Option, Predicate, Iterable } from 'effect'
import * as ts from 'typescript/unstable/ast'
import { createVirtualFileSystem } from 'typescript/unstable/fs'
import { API } from 'typescript/unstable/sync'
import { assert, describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'

const ROOT = nodePath.resolve(import.meta.dirname, '../../../..')
const SOURCE = nodePath.join(ROOT, 'src')
const ENTRYPOINTS = [
  'src/api/worker.ts',
  'src/web/worker.ts',
  'src/web/effect-ui/entry.server.ts',
  'src/web/effect-ui/entry.client.ts',
]
const manifestPath = nodePath.join(ROOT, 'package.json')
const manifestText = await fs.readFile(manifestPath, 'utf8')
const packageDefinition = z
  .object({
    name: z.string(),
    imports: z.record(z.string(), z.string()),
    exports: z.record(z.string(), z.string()),
  })
  .parse(JSON.parse(manifestText))
const packageImports = packageDefinition.imports
const STORAGE_CAPABILITIES = new Set(['DB', 'KV', 'R2'])

type ModuleInfo = Readonly<{
  imports: string[]
  capabilities: string[]
}>

const sourceFiles = async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory, { withFileTypes: true })
  const files = await Promise.all(
    entries.map(async (entry) => {
      const path = nodePath.join(directory, entry.name)
      if (entry.isDirectory()) {
        return sourceFiles(path)
      }
      return /\.tsx?$/u.test(path) && !/\.(?:test|d)\.tsx?$/u.test(path) ? [path] : []
    }),
  )
  return files.flat()
}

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
  const configFile = nodePath.join(ROOT, 'tsconfig.core-boundary.json')
  const config = JSON.stringify({
    compilerOptions: { target: 'esnext', noLib: true, noResolve: true, types: [], jsx: 'preserve' },
    files: Object.keys(sources),
  })
  const api = new API({ fs: createVirtualFileSystem({ ...sources, [configFile]: config }) })
  try {
    const project = api.updateSnapshot({ openProjects: [configFile] }).getProject(configFile)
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
      graph.set(nodePath.normalize(path), { imports, capabilities })
    })
    return graph
  } finally {
    api.close()
  }
}

const moduleTarget = function moduleTarget(from: string, specifier: string): string | undefined {
  if (specifier.startsWith('.')) {
    return nodePath.resolve(nodePath.dirname(from), specifier)
  }
  if (specifier.startsWith('@/')) {
    return nodePath.join(SOURCE, 'web', specifier.slice(2))
  }
  if (specifier === packageDefinition.name || specifier.startsWith(`${packageDefinition.name}/`)) {
    const key = specifier === packageDefinition.name ? '.' : `.${specifier.slice(packageDefinition.name.length)}`
    const exported = packageDefinition.exports[key]
    if (!exported) {
      assert.fail(`Unresolved self-reference ${specifier} from ${nodePath.relative(ROOT, from)}`)
    }
    return nodePath.resolve(ROOT, exported)
  }
  if (specifier.startsWith('#')) {
    const exact = packageImports[specifier]
    if (exact) {
      return nodePath.resolve(ROOT, exact)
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
        return Option.some(nodePath.resolve(ROOT, replacement.replace('*', capture)))
      }
      return Option.none()
    })
    return Option.getOrUndefined(match)
  }
  return undefined
}

const resolveModule = function resolveModule(
  from: string,
  specifier: string,
  graph: ReadonlyMap<string, ModuleInfo>,
): string | undefined {
  const target = moduleTarget(from, specifier)
  if (Predicate.isNullish(target) || String.isEmpty(target)) {
    return undefined
  }
  // oxlint-disable-next-line node/no-sync -- Resolve assets at the import path so missing files and dangling symlinks fall through to the unresolved-import assertion.
  if (/\.(?:css|json|svg|png|webp|woff2)$/u.test(target) && existsSync(target)) {
    return undefined
  }
  const candidates = [
    target,
    `${target}.ts`,
    `${target}.tsx`,
    nodePath.join(target, 'index.ts'),
    nodePath.join(target, 'index.tsx'),
  ]
  const found = candidates.find((candidate) => graph.has(candidate))
  if (Predicate.isNullish(found) || String.isEmpty(found)) {
    assert.fail(`Unresolved application import ${specifier} from ${nodePath.relative(ROOT, from)}`)
  }
  return found
}

const violations = function violations(
  graph: ReadonlyMap<string, ModuleInfo>,
  entrypoints: Readonly<string[]>,
): string[] {
  const failures: string[] = []
  const visited = new Set<string>()
  const walk = (path: string, chain: Readonly<string[]>): void => {
    if (visited.has(path)) {
      return
    }
    visited.add(path)
    const info = graph.get(path)
    if (!info) {
      assert.fail(`Missing application entrypoint ${path}`)
    }
    const localPath = nodePath.relative(ROOT, path)
    const next = [...chain, localPath]
    if (/^src\/(?:services|db|plugins|plugin-sdk)\//u.test(localPath)) {
      failures.push(`${next.join(' -> ')}: Core implementation reached from a public adapter`)
      return
    }
    Iterable.forEach(info.capabilities, (capability) => {
      failures.push(`${next.join(' -> ')}: ${capability}`)
    })
    Iterable.forEach(info.imports, (specifier) => {
      if (/^(?:hono(?:\/|$)|@effront\/)/u.test(specifier)) {
        failures.push(`${next.join(' -> ')} -> ${specifier}: retired HTTP or UI framework imported by a public adapter`)
        return
      }
      if (/^(?:drizzle-orm(?:\/|$)|node:sqlite$)/u.test(specifier)) {
        failures.push(`${next.join(' -> ')} -> ${specifier}: database runtime imported by a public adapter`)
        return
      }
      const dependency = resolveModule(path, specifier, graph)
      if (Predicate.isNotNullish(dependency) && String.isNonEmpty(dependency)) {
        walk(dependency, next)
      }
    })
  }
  Iterable.forEach(entrypoints, (entrypoint) => {
    walk(nodePath.resolve(ROOT, entrypoint), [])
  })
  return failures
}

const reverseViolations = function reverseViolations(graph: ReadonlyMap<string, ModuleInfo>): string[] {
  const failures: string[] = []
  Iterable.forEach(graph, ([path, info]) => {
    const localPath = nodePath.relative(ROOT, path)
    if (!/^src\/(?:core|contracts|services|db|plugins|plugin-sdk)\//u.test(localPath)) {
      return
    }
    Iterable.forEach(info.imports, (specifier) => {
      const dependency = resolveModule(path, specifier, graph)
      if (
        Predicate.isNotNullish(dependency) &&
        String.isNonEmpty(dependency) &&
        /^src\/(?:api|web)\//u.test(nodePath.relative(ROOT, dependency))
      ) {
        failures.push(
          `${localPath} -> ${nodePath.relative(ROOT, dependency)}: shared implementation depends on a public adapter`,
        )
      }
    })
  })
  return failures
}

const fixtureViolations = (text: string): string[] => {
  const entry = nodePath.join(SOURCE, 'api', 'boundary-fixture.ts')
  const barrel = nodePath.join(SOURCE, 'core', 'boundary-fixture.ts')
  const domain = nodePath.join(SOURCE, 'services', 'boundary-fixture.ts')
  const graph = analyze({
    [entry]: text,
    [barrel]: "export { query } from '../services/boundary-fixture'",
    [domain]: 'export const query = () => undefined',
  })
  return violations(graph, [entry])
}

describe('private Core ownership', () => {
  test('native API and Web graphs cannot reach storage, domain implementations or retired frameworks', async () => {
    const files = await sourceFiles(SOURCE)
    const sources = Object.fromEntries(
      await Promise.all(files.map(async (path) => [path, await fs.readFile(path, 'utf8')] as const)),
    )
    const graph = analyze(sources)
    expect([...violations(graph, ENTRYPOINTS), ...reverseViolations(graph)]).toStrictEqual([])
  })

  test.each([
    "import type { query } from '../core/boundary-fixture'",
    "import { type query } from '../core/boundary-fixture'",
  ])('checks the public boundary for %s', (source) => {
    expect(fixtureViolations(source)).toStrictEqual([])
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
  ])('checks the public boundary for %s', (source) => {
    expect(fixtureViolations(source)).toHaveLength(1)
  })

  test("export { query } from '../core/boundary-fixture'", () => {
    expect(fixtureViolations("export { query } from '../core/boundary-fixture'")).toStrictEqual([
      'src/api/boundary-fixture.ts -> src/core/boundary-fixture.ts -> src/services/boundary-fixture.ts: Core implementation reached from a public adapter',
    ])
  })

  test('void env.DB.prepare("SELECT 1")', () => {
    expect(fixtureViolations('void env.DB.prepare("SELECT 1")')).toStrictEqual([
      'src/api/boundary-fixture.ts: direct .DB capability',
    ])
  })

  test('rejects shared runtime dependencies on adapters without rejecting shared type references', () => {
    const adapter = nodePath.join(SOURCE, 'web', 'boundary-fixture.ts')
    const shared = nodePath.join(SOURCE, 'contracts', 'boundary-fixture.ts')
    const source = (text: string): Map<string, ModuleInfo> =>
      analyze({
        [adapter]: 'export const value = 1',
        [shared]: text,
      })
    expect(reverseViolations(source("import type { value } from '../web/boundary-fixture'"))).toStrictEqual([])
    expect(reverseViolations(source("export { value } from '../web/boundary-fixture'"))).toStrictEqual([
      'src/contracts/boundary-fixture.ts -> src/web/boundary-fixture.ts: shared implementation depends on a public adapter',
    ])
    expect(reverseViolations(source("void import('../web/boundary-fixture')"))).toHaveLength(1)
  })

  test('follows the package self-reference used by the native client prebundle', () => {
    const entry = nodePath.join(SOURCE, 'api', 'boundary-fixture.ts')
    const client = nodePath.join(SOURCE, 'core', 'client.ts')
    const domain = nodePath.join(SOURCE, 'services', 'boundary-fixture.ts')
    const graph = analyze({
      [entry]: "import { query } from 'projektor/core-client'",
      [client]: "export { query } from '../services/boundary-fixture'",
      [domain]: 'export const query = () => undefined',
    })
    expect(violations(graph, [entry])).toStrictEqual([
      'src/api/boundary-fixture.ts -> src/core/client.ts -> src/services/boundary-fixture.ts: Core implementation reached from a public adapter',
    ])
  })
})
