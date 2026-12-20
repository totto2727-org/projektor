import { assert } from '@effect/vitest'
import { Effect, FileSystem, Iterable, String, Predicate } from 'effect'
import * as ts from 'typescript/ast'
import { createFileSystem } from 'typescript/fs'
import { API } from 'typescript/sync'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { paths, readSourceText, runSourceEffect, sourceTree } from './source-files.ts'

export const SRC = paths.join(import.meta.dirname, '../..')
export const SERVICES = paths.join(SRC, '..', 'services')
export const COMMANDS = paths.join(SERVICES, 'commands')
const CORE = paths.join(SRC, '..', 'core')
export const CORE_API = paths.join(CORE, 'api')
export const MCP = paths.join(SRC, 'mcp')
export const ROUTES = paths.join(SRC, 'routes')

const isTsFile = (path: string): boolean => path.endsWith('.ts')
const directorySources = new Map<string, string[]>()
const diskSources = new Map<string, string>()

export const snapshotParitySources = async function snapshotParitySources(): Promise<void> {
  await runSourceEffect(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* Effect.forEach([COMMANDS, CORE_API, MCP, ROUTES], (directory) =>
        Effect.map(fs.readDirectory(directory), (names) => {
          directorySources.set(
            directory,
            names.filter((name) => isTsFile(name)).map((name) => paths.join(directory, name)),
          )
        }),
      )
      const groups = yield* Effect.forEach(
        [SERVICES, paths.join(SRC, 'services'), CORE_API, MCP, ROUTES],
        (directory) => sourceTree(directory, isTsFile),
      )
      const files = [
        ...groups.flat(),
        paths.join(SRC, 'worker.ts'),
        paths.join(CORE, 'worker.ts'),
        paths.join(CORE, 'files.ts'),
        paths.join(CORE, 'shared-logo.ts'),
      ]
      yield* Effect.forEach(
        files,
        (path) =>
          Effect.map(readSourceText(path), (text) => {
            diskSources.set(path, text)
          }),
        { concurrency: 16, discard: true },
      )
    }),
  )
}

/**
 * A directory expands to its .ts files; a file path is taken as-is.
 *
 * @param {string} path A TypeScript file or its containing directory.
 * @returns {string[]} The source paths to scan for MCP parity.
 */
export const expandToFiles = function expandToFiles(path: string): string[] {
  if (isTsFile(path)) {
    return [path]
  }
  const files = directorySources.get(path)
  if (!files) {
    assert.fail(`Missing parity source directory: ${path}`)
  }
  return files
}

/** Qualified import bindings keep facade names distinct from their canonical domain operations. */
export interface SourceModule {
  path: string
  ast: ts.SourceFile
  imports: Map<string, { path: string; name?: string }>
  reexports: Map<string, { path: string; name: string }>
  functions: Map<string, ts.Node>
}

const parseSource = function parseSource(path: string, source: string): ts.SourceFile {
  const configFile = `${path}.parity.json`
  const api = new API()
  try {
    const [project] = api
      .createSnapshot({
        fileSystem: createFileSystem([
          [path, source],
          [
            configFile,
            JSON.stringify({
              compilerOptions: { target: 'esnext', noLib: true, noResolve: true, types: [] },
              files: [path],
            }),
          ],
        ]),
        openProjects: [configFile],
      })
      .getProjects()
    const ast = project.program.getSourceFile(path)
    if (!ast) {
      assert.fail(`Could not parse parity source: ${path}`)
    }
    return ast
  } finally {
    api.close()
  }
}

const modules = new Map<string, SourceModule>()
export const sourceModule = function sourceModule(path: string, sourceOverride?: string): SourceModule {
  const cached = modules.get(path)
  if (cached) {
    return cached
  }
  const source = sourceOverride ?? diskSources.get(path)
  if (Predicate.isNullish(source)) {
    assert.fail(`Missing parity source: ${path}`)
  }
  const ast = parseSource(path, source)
  const imports: SourceModule['imports'] = new Map()
  const reexports: SourceModule['reexports'] = new Map()
  Iterable.forEach(ast.statements, (declaration): void => {
    if (!ts.isImportDeclaration(declaration) && !ts.isExportDeclaration(declaration)) {
      return
    }
    if (!declaration.moduleSpecifier || !ts.isStringLiteral(declaration.moduleSpecifier)) {
      return
    }
    const specifier = declaration.moduleSpecifier.text
    const resolveTarget = (): string | undefined => {
      if (specifier.startsWith('#')) {
        const url = new URL(import.meta.resolve(specifier))
        // oxlint-disable-next-line rules/no-effect-runtime-run -- NodePath converts the resolved file URL synchronously at the compiler's import boundary.
        return Effect.runSync(paths.fromFileUrl(url))
      }
      return specifier.startsWith('.') ? paths.join(path, '..', `${specifier.replace(/\.ts$/u, '')}.ts`) : undefined
    }
    const target = resolveTarget()
    if (Predicate.isNullish(target) || String.isEmpty(target)) {
      return
    }
    const bindings = ts.isImportDeclaration(declaration)
      ? declaration.importClause?.namedBindings
      : declaration.exportClause
    if (bindings && ts.isNamespaceImport(bindings)) {
      imports.set(bindings.name.text, { path: target })
    }
    if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
      Iterable.forEach<ts.ExportSpecifier | ts.ImportSpecifier>(bindings.elements, (binding): void => {
        const reference = { path: target, name: binding.propertyName?.text ?? binding.name.text }
        imports.set(binding.name.text, reference)
        if (ts.isExportDeclaration(declaration) && !declaration.isTypeOnly && !binding.isTypeOnly) {
          reexports.set(binding.name.text, reference)
        }
      })
    }
  })
  const functions = new Map<string, ts.Node>()
  Iterable.forEach(ast.statements, (node): void => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      functions.set(node.name.text, node.body)
    }
    if (ts.isVariableStatement(node)) {
      Iterable.forEach(node.declarationList.declarations, (declaration): void => {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) {
          functions.set(declaration.name.text, declaration.initializer)
        }
      })
    }
  })
  const module = { path, ast, imports, reexports, functions }
  modules.set(path, module)
  return module
}

export const importedSymbol = function importedSymbol(
  module: SourceModule,
  expression: ts.Node,
): { path: string; name: string } | undefined {
  if (ts.isIdentifier(expression)) {
    const target = module.imports.get(expression.text)
    if (target && isNonEmptyText(target.name)) {
      return { path: target.path, name: target.name }
    }
    if (module.functions.has(expression.text)) {
      return { path: module.path, name: expression.text }
    }
  }
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
    const target = module.imports.get(expression.expression.text)
    if (target && !isNonEmptyText(target.name)) {
      return { path: target.path, name: expression.name.text }
    }
  }
  return undefined
}

export const coreMethods = new Map<string, { module: SourceModule; node: ts.Node }>()
export const coreMethodName = /^api[A-Z]/u

const recordCoreMethod = function recordCoreMethod(module: SourceModule, name: string, node: ts.Node): void {
  if (coreMethods.has(name)) {
    assert.fail(`Duplicate named Core operation: ${name}`)
  }
  coreMethods.set(name, { module, node })
}

export const usesOrderedFields = function usesOrderedFields(module: SourceModule, expression: ts.Node): boolean {
  const factory = importedSymbol(module, expression)
  return factory?.path === paths.join(SRC, '..', 'contracts', 'ordered-fields.ts') && factory.name === 'fieldsInOrder'
}

interface OrderedFieldEntry {
  name: string
  value: ts.Node
}

const CORE_OPERATION_NAME_ARGUMENT = 0
const coreDescriptorFactories = new Set(['operation', 'effectOperation', 'personalCredential', 'globalRead'])

const coreDescriptorEntry = function coreDescriptorEntry(
  module: SourceModule,
  entry: ts.CallExpression,
): OrderedFieldEntry[] {
  const factory = importedSymbol(module, entry.expression)
  if (factory?.path !== paths.join(CORE_API, 'domain-bindings.ts') || !coreDescriptorFactories.has(factory.name)) {
    return []
  }
  const name = entry.arguments.at(CORE_OPERATION_NAME_ARGUMENT)
  if (Predicate.isNullish(name) || !ts.isStringLiteral(name) || !coreMethodName.test(name.text)) {
    assert.fail(`Unresolved Core operation name in ${module.path}`)
  }
  return [{ name: name.text, value: entry }]
}

export const orderedFieldEntries = function orderedFieldEntries(
  module: SourceModule,
  call: ts.CallExpression,
): OrderedFieldEntry[] {
  const [entries] = call.arguments
  if (
    !usesOrderedFields(module, call.expression) ||
    Predicate.isNullish(entries) ||
    !ts.isArrayLiteralExpression(entries)
  ) {
    return []
  }
  return entries.elements.flatMap((entry): OrderedFieldEntry[] => {
    if (ts.isCallExpression(entry)) {
      return coreDescriptorEntry(module, entry)
    }
    if (!ts.isArrayLiteralExpression(entry)) {
      return []
    }
    const [name, value] = entry.elements
    return Predicate.isNotNullish(name) && ts.isStringLiteral(name) && Predicate.isNotNullish(value)
      ? [{ name: name.text, value }]
      : []
  })
}

export const indexCoreMethods = (): void => {
  Iterable.forEach(
    expandToFiles(CORE_API).filter((path) => !path.endsWith('.test.ts')),
    (path): void => {
      const module = sourceModule(path)
      const visit = function visit(node: ts.Node): void {
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && coreMethodName.test(node.name.text)) {
          recordCoreMethod(module, node.name.text, node.initializer)
        }
        if (ts.isCallExpression(node)) {
          Iterable.forEach(orderedFieldEntries(module, node), ({ name, value }): void => {
            if (coreMethodName.test(name)) {
              recordCoreMethod(module, name, value)
            }
          })
        }
        node.forEachChild(visit)
      }
      visit(module.ast)
    },
  )
}
