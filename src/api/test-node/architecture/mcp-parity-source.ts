// oxlint-disable-next-line rules/no-node-imports -- The parity visitor enumerates directories synchronously and reads source only after checking its cache and in-memory override.
import { readdirSync, readFileSync } from 'node:fs'
// oxlint-disable-next-line rules/no-node-imports -- Resolve relative imports to native paths so disk modules and in-memory fixtures share the same keys.
import nodePath from 'node:path'
// oxlint-disable-next-line rules/no-node-imports -- Decode resolved package file URLs to exact native filenames, including escaped spaces, hashes and percent signs.
import { fileURLToPath } from 'node:url'

import { Iterable, String, Predicate } from 'effect'
import * as ts from 'typescript/unstable/ast'
import { createVirtualFileSystem } from 'typescript/unstable/fs'
import { API } from 'typescript/unstable/sync'
import { assert } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

export const SRC = nodePath.join(import.meta.dirname, '../..')
export const SERVICES = nodePath.join(SRC, '..', 'services')
export const COMMANDS = nodePath.join(SERVICES, 'commands')

const tsFiles = function tsFiles(dir: string): string[] {
  // oxlint-disable-next-line node/no-sync -- The synchronous parity visitor expands each directory when visited so it sees current files and reports missing roots immediately.
  return readdirSync(dir).filter((file) => file.endsWith('.ts'))
}

/**
 * A directory expands to its .ts files; a file path is taken as-is.
 *
 * @param {string} path A TypeScript file or its containing directory.
 * @returns {string[]} The source paths to scan for MCP parity.
 */
export const expandToFiles = function expandToFiles(path: string): string[] {
  return path.endsWith('.ts') ? [path] : tsFiles(path).map((fileName) => nodePath.join(path, fileName))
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
  const api = new API({
    fs: createVirtualFileSystem({
      [path]: source,
      [configFile]: JSON.stringify({
        compilerOptions: { target: 'esnext', noLib: true, noResolve: true, types: [] },
        files: [path],
      }),
    }),
  })
  try {
    const ast = api
      .updateSnapshot({ openProjects: [configFile] })
      .getProject(configFile)
      ?.program.getSourceFile(path)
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
  // oxlint-disable-next-line node/no-sync -- The AST visitor needs the module immediately and reads disk only when neither the cache nor an in-memory fixture supplies it.
  const source = sourceOverride ?? readFileSync(path, 'utf8')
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
        return fileURLToPath(import.meta.resolve(specifier))
      }
      return specifier.startsWith('.') ? nodePath.join(path, '..', `${specifier.replace(/\.ts$/u, '')}.ts`) : undefined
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
  return (
    factory?.path === nodePath.join(SRC, '..', 'contracts', 'ordered-fields.ts') && factory.name === 'fieldsInOrder'
  )
}

interface OrderedFieldEntry {
  name: string
  value: ts.Node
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
    expandToFiles(nodePath.join(SRC, '..', 'core', 'api')).filter((path) => !path.endsWith('.test.ts')),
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
