// oxlint-disable-next-line rules/no-node-imports -- Compare native source paths with the command and Worker directories when tracing imports.
import nodePath from 'node:path'

import { Array, Iterable, String, Predicate } from 'effect'
import * as ts from 'typescript/unstable/ast'
import { assert } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import {
  SRC,
  SERVICES,
  COMMANDS,
  expandToFiles,
  sourceModule,
  importedSymbol,
  coreMethods,
  coreMethodName,
  usesOrderedFields,
  orderedFieldEntries,
} from './mcp-parity-source.ts'
import type { SourceModule } from './mcp-parity-source.ts'

type BinaryValue = string | boolean | undefined

const isTruthyBinaryValue = (value: BinaryValue): boolean =>
  value === true || (Predicate.isString(value) && String.isNonEmpty(value))

interface BinaryContext {
  pathname: string
  method: string
  values: Map<string, BinaryValue>
}
const knownBinaryValue = function knownBinaryValue(
  operator: ts.SyntaxKind,
  left: string | boolean,
  right: string | boolean,
): BinaryValue {
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
    return isTruthyBinaryValue(left) && isTruthyBinaryValue(right)
  }
  if (operator === ts.SyntaxKind.BarBarToken) {
    return isTruthyBinaryValue(left) || isTruthyBinaryValue(right)
  }
  if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken) {
    return left === right
  }
  return operator === ts.SyntaxKind.ExclamationEqualsEqualsToken ? left !== right : undefined
}

const binaryExpressionValue = function binaryExpressionValue(
  operator: ts.SyntaxKind,
  left: BinaryValue,
  right: BinaryValue,
): BinaryValue {
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken && (left === false || right === false)) {
    return false
  }
  if (operator === ts.SyntaxKind.BarBarToken && (left === true || right === true)) {
    return true
  }
  if (Predicate.isNullish(left) || Predicate.isNullish(right)) {
    return undefined
  }
  return knownBinaryValue(operator, left, right)
}

const parseRegexLiteral = function parseRegexLiteral(text: string): RegExp {
  const end = text.lastIndexOf('/')
  const delimiterWidth = '/'.length
  return new RegExp(text.slice(delimiterWidth, end), text.slice(end + delimiterWidth))
}

const regexpValue = function regexpValue(node: ts.Node, evaluate: (node: ts.Node) => BinaryValue): BinaryValue {
  const readsGroups = ts.isPropertyAccessExpression(node) && node.name.text === 'groups'
  const matchCall = readsGroups ? node.expression : node
  if (
    ts.isCallExpression(matchCall) &&
    ts.isPropertyAccessExpression(matchCall.expression) &&
    matchCall.expression.name.text === 'exec' &&
    ts.isRegularExpressionLiteral(matchCall.expression.expression)
  ) {
    const { text } = matchCall.expression.expression
    const [argument] = matchCall.arguments
    const input = Predicate.isNotNullish(argument) ? evaluate(argument) : undefined
    if (Predicate.isString(input)) {
      const match = parseRegexLiteral(text).exec(input)
      return readsGroups ? Predicate.isNotNullish(match?.groups) : Predicate.isNotNullish(match)
    }
  }
  return undefined
}

const valueOf = function valueOf(node: ts.Node, context: BinaryContext): BinaryValue {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text
  }
  if (ts.isIdentifier(node)) {
    return context.values.get(node.text)
  }
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'pathname' && ts.isNewExpression(node.expression)) {
    return context.pathname
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    if (node.expression.text === 'url' && node.name.text === 'pathname') {
      return context.pathname
    }
    if (node.expression.text === 'request' && node.name.text === 'method') {
      return context.method
    }
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const value = valueOf(node.operand, context)
    return Predicate.isNullish(value) ? undefined : !isTruthyBinaryValue(value)
  }
  if (ts.isBinaryExpression(node)) {
    return binaryExpressionValue(node.operatorToken.kind, valueOf(node.left, context), valueOf(node.right, context))
  }
  return regexpValue(node, (argument) => valueOf(argument, context))
}

const pathLiteral = function pathLiteral(node: ts.Node | undefined): string | undefined {
  if (!node) {
    return undefined
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text
  }
  if (ts.isTemplateExpression(node)) {
    return `${node.head.text}__value__`
  }
  return undefined
}

const visitBranches = function visitBranches(
  child: ts.IfStatement,
  binaryContext: BinaryContext,
  visit: (node: ts.Node) => boolean,
): boolean {
  const condition = valueOf(child.expression, binaryContext)
  if (Predicate.isNotNullish(condition)) {
    const branch = isTruthyBinaryValue(condition) ? child.thenStatement : child.elseStatement
    return branch ? visit(branch) : false
  }
  const thenReturns = visit(child.thenStatement)
  const elseReturns = child.elseStatement ? visit(child.elseStatement) : false
  return thenReturns && elseReturns
}

const visitBinaryControl = function visitBinaryControl(
  child: ts.Node,
  binaryContext: BinaryContext,
  visit: (node: ts.Node) => boolean,
): boolean | undefined {
  if (ts.isIfStatement(child)) {
    return visitBranches(child, binaryContext, visit)
  }
  if (ts.isBlock(child)) {
    return child.statements.some((statement) => visit(statement))
  }
  if (ts.isTryStatement(child)) {
    return visit(child.tryBlock)
  }
  if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name) && child.initializer) {
    binaryContext.values.set(child.name.text, valueOf(child.initializer, binaryContext))
  }
  return undefined
}

const isFunctionStatement = Predicate.or(ts.isFunctionDeclaration, ts.isVariableStatement)

/*
 * The API Worker registers eight REST endpoints directly.
 * Three call service functions for GET and POST /api/workspaces and GET /api/projects.
 * Scanning only routes/ made those read as unwired, which is how two
 * MCP_ONLY entries came to claim a REST equivalent was missing when one existed, and how
 * listAllProjects got swallowed by the internal-by-construction rule. PROJ-638.
 */
/**
 * The concrete R2 wrappers replace route-local I/O, not the metadata contracts.
 * Follow their actual local calls instead of treating an import as the entire path.
 * Only these HTTP I/O entry points are expanded: ordinary domain helpers are not
 * independent surface operations merely because another command calls them.
 */
export const FILE_IO_WRAPPERS = ['uploadStoredAttachment', 'getStoredAttachment', 'deleteStoredAttachment'] as const

// Named re-exports can place a public command implementation in a service query module.
export const exportedDomainFunctions = new Map<string, { path: string; name: string }>()
interface TraceContext {
  binary?: BinaryContext
  visited?: Set<string>
}

interface CallTrace {
  module: SourceModule
  binaryRequest: (pathname: string, method: string) => void
  native: (name: string) => void
  target: (path: string, name: string) => void
}
const traceCall = (
  child: ts.CallExpression,
  method: string,
  { module, binaryRequest, native, target }: CallTrace,
): void => {
  const { expression } = child
  const imported = importedSymbol(module, expression)
  if (imported?.name === 'coreFileRequest') {
    const pathname = pathLiteral(child.arguments[1])
    if (Predicate.isNullish(pathname) || String.isEmpty(pathname)) {
      assert.fail(`Unresolved Core file path in ${module.path}`)
    }
    binaryRequest(pathname, method)
  } else if (ts.isPropertyAccessExpression(expression) && coreMethodName.test(expression.name.text)) {
    native(expression.name.text)
  } else if (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === 'fetch' &&
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.name.text === 'CORE'
  ) {
    const [request] = child.arguments
    const pathname =
      Predicate.isNotNullish(request) && ts.isNewExpression(request) ? pathLiteral(request.arguments?.[0]) : undefined
    if (Predicate.isNullish(pathname) || String.isEmpty(pathname)) {
      assert.fail(`Unresolved native fetch address in ${module.path}`)
    }
    binaryRequest(new URL(pathname).pathname, method)
  } else if (imported) {
    target(imported.path, imported.name)
  }
  // Factory arguments bind commands just as calls do: operation(..., agents.registerAgent).
  Iterable.forEach(child.arguments, (argument): void => {
    const reference = importedSymbol(module, argument)
    if (reference) {
      target(reference.path, reference.name)
    }
  })
}

const policyMethod = function policyMethod(policy: ts.Expression | undefined): ts.Expression | undefined {
  if (Predicate.isNullish(policy) || !ts.isObjectLiteralExpression(policy)) {
    return policy
  }
  const [method] = policy.properties.flatMap((property) =>
    ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'method'
      ? [property.initializer]
      : [],
  )
  return method
}

const routeMethod = function routeMethod(module: SourceModule, call: ts.CallExpression): string | undefined {
  const route = importedSymbol(module, call.expression)
  if (
    route?.path !== nodePath.join(SRC, 'http', 'route.ts') ||
    !['publicRoute', 'authenticatedRoute', 'workspaceRoute'].includes(route.name)
  ) {
    return undefined
  }
  const [policy] = call.arguments
  const method = policyMethod(policy)
  if (Predicate.isNullish(method) || !ts.isStringLiteral(method)) {
    assert.fail(`Unresolved HTTP method in ${module.path}`)
  }
  return method.text
}

const isTraceableModule = (path: string, binary?: BinaryContext): boolean =>
  Boolean(
    path.startsWith(nodePath.join(SRC, 'services')) ||
    path.startsWith(nodePath.join(SRC, '..', 'core', 'api')) ||
    (binary &&
      [nodePath.join(SRC, '..', 'core', 'files.ts'), nodePath.join(SRC, '..', 'core', 'shared-logo.ts')].includes(
        path,
      )),
  )

/**
 * Trace named functions, native method bindings and only the selected binary request branch.
 *
 * @param {SourceModule} module The parsed module that owns the node.
 * @param {ts.Node} node The function or statement to trace.
 * @param {TraceContext} context The selected binary request branch and the targets visited along this path.
 * @returns {Set<string>} The qualified domain operations reachable from the selected node.
 */
export const domainOperations = function domainOperations(
  module: SourceModule,
  node: ts.Node,
  { binary, visited = new Set<string>() }: TraceContext = {},
): Set<string> {
  const keys = new Set<string>()
  const merge = (items: Iterable<string>): void => {
    Iterable.forEach(items, (key): void => {
      keys.add(key)
    })
  }
  const followImplementation = (path: string, name: string, followImport: CallTrace['target']): void => {
    const implementation = sourceModule(path)
    const body = implementation.functions.get(name)
    if (body) {
      merge(domainOperations(implementation, body, { binary, visited: new Set(visited) }))
    } else {
      const reexport = implementation.imports.get(name)
      if (reexport && isNonEmptyText(reexport.name)) {
        followImport(reexport.path, reexport.name)
      }
    }
  }
  const target = function target(path: string, name: string): void {
    const id = `${path}:${name}`
    if (visited.has(id)) {
      return
    }
    if (exportedDomainFunctions.has(id) || path.startsWith(`${COMMANDS}/`)) {
      const reexport = sourceModule(path).reexports.get(name)
      if (reexport) {
        visited.add(id)
        target(reexport.path, reexport.name)
        return
      }
      keys.add(`${nodePath.basename(path)}:${name}`)
      if (!(FILE_IO_WRAPPERS as Readonly<string[]>).includes(name)) {
        return
      }
    } else if (!isTraceableModule(path, binary)) {
      return
    }
    visited.add(id)
    followImplementation(path, name, target)
  }
  const native = function native(name: string): void {
    const handler = coreMethods.get(name)
    if (handler) {
      merge(domainOperations(handler.module, handler.node, { visited: new Set([...visited, name]) }))
    } else {
      assert.fail(`No concrete Core handler for ${name}`)
    }
  }
  const binaryRequest = function binaryRequest(pathname: string, method: string): void {
    const worker = sourceModule(nodePath.join(SRC, '..', 'core', 'worker.ts'))
    const findFetch = function findFetch(child: ts.Node): void {
      if (ts.isPropertyAssignment(child) && ts.isIdentifier(child.name) && child.name.text === 'fetch') {
        merge(
          domainOperations(worker, child.initializer, {
            binary: { pathname: pathname.split('?')[0], method, values: new Map() },
          }),
        )
        return
      }
      child.forEachChild(findFetch)
    }
    findFetch(worker.ast)
  }
  const calls = { module, binaryRequest, native, target }
  const visit = function visit(child: ts.Node, method = binary?.method ?? 'GET'): boolean {
    if (binary) {
      const returns = visitBinaryControl(child, binary, (nested) => visit(nested, method))
      if (Predicate.isNotNullish(returns)) {
        return returns
      }
    }
    const isCall = ts.isCallExpression(child)
    if (isCall) {
      traceCall(child, method, calls)
    }
    const nestedMethod = (isCall ? routeMethod(module, child) : undefined) ?? method
    child.forEachChild((nested) => {
      visit(nested, nestedMethod)
    })
    return Predicate.isNotNullish(binary) && ts.isReturnStatement(child)
  }
  visit(node)
  return keys
}

const importedEffectName = function importedEffectName(module: SourceModule, name: string): boolean {
  return module.ast.statements.some((statement) => {
    if (
      !ts.isImportDeclaration(statement) ||
      statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== 'effect'
    ) {
      return false
    }
    const bindings = statement.importClause?.namedBindings
    return Boolean(
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some(
        (item) =>
          !item.isTypeOnly && (item.propertyName?.text ?? item.name.text) === 'Effect' && item.name.text === name,
      ),
    )
  })
}

const EFFECT_BODY_ARGUMENT_INDEX = 0

const effectFunctionBody = function effectFunctionBody(
  module: SourceModule,
  initializer: ts.Expression,
): ts.Node | undefined {
  if (!ts.isCallExpression(initializer) || !ts.isCallExpression(initializer.expression)) {
    return undefined
  }
  const factory = initializer.expression.expression
  const body = initializer.arguments.at(EFFECT_BODY_ARGUMENT_INDEX)
  return ts.isPropertyAccessExpression(factory) &&
    factory.name.text === 'fn' &&
    ts.isIdentifier(factory.expression) &&
    importedEffectName(module, factory.expression.text) &&
    Predicate.isNotNullish(body) &&
    ts.isFunctionExpression(body) &&
    body.asteriskToken
    ? body.body
    : undefined
}

const declaredFunctions = function declaredFunctions(
  module: SourceModule,
  statement: ts.FunctionDeclaration | ts.VariableStatement,
): { name: string; body: ts.Node }[] {
  if (ts.isFunctionDeclaration(statement)) {
    return statement.name && statement.body ? [{ body: statement.body, name: statement.name.text }] : []
  }
  return statement.declarationList.declarations.flatMap(({ name, initializer }) => {
    if (!ts.isIdentifier(name) || !initializer) {
      return []
    }
    const body =
      ts.isFunctionExpression(initializer) && initializer.name?.text === name.text
        ? initializer.body
        : effectFunctionBody(module, initializer)
    return body ? [{ name: name.text, body }] : []
  })
}

const exportedFunctionNames = (path: string): string[] => {
  const module = sourceModule(path)
  return module.ast.statements
    .filter(isFunctionStatement)
    .filter((statement) => statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) === true)
    .flatMap((statement) => declaredFunctions(module, statement).map(({ name }) => name))
}

export const indexDomainFunctions = (): void => {
  Iterable.forEach(expandToFiles(COMMANDS), (path) => {
    Iterable.forEach(exportedFunctionNames(path), (name) => {
      exportedDomainFunctions.set(`${path}:${name}`, { path, name })
    })
    Iterable.forEach(sourceModule(path).reexports.values(), (target) => {
      if (
        target.path.startsWith(`${SERVICES}/`) &&
        !target.path.startsWith(`${COMMANDS}/`) &&
        exportedFunctionNames(target.path).includes(target.name)
      ) {
        exportedDomainFunctions.set(`${target.path}:${target.name}`, target)
      }
    })
  })
}

export const serviceOperationsUsedIn = function serviceOperationsUsedIn(...paths: string[]): Set<string> {
  const files = paths.flatMap((path) => expandToFiles(path)).filter((path) => !path.endsWith('.test.ts'))
  return new Set(
    Iterable.flatMap(files, (path) => {
      const module = sourceModule(path)
      return Iterable.flatMap(module.ast.statements, (statement) =>
        ts.isImportDeclaration(statement) ||
        (isFunctionStatement(statement) && Array.isArrayNonEmpty(declaredFunctions(module, statement)))
          ? []
          : domainOperations(module, statement),
      )
    }),
  )
}

export const fileIoCalls = function fileIoCalls(module: SourceModule): Map<string, Set<string>> {
  const calls = new Map<string, Set<string>>()
  const functions = module.ast.statements
    .filter(isFunctionStatement)
    .flatMap((statement) => declaredFunctions(module, statement))
  Iterable.forEach(functions, (fn): void => {
    const names = new Set<string>()
    const visit = function visit(child: ts.Node): void {
      if (
        ts.isCallExpression(child) &&
        ts.isIdentifier(child.expression) &&
        !usesOrderedFields(module, child.expression)
      ) {
        names.add(child.expression.text)
      }
      child.forEachChild(visit)
    }
    visit(fn.body)
    calls.set(fn.name, names)
  })
  return calls
}

const sourceToolName = function sourceToolName(
  module: SourceModule,
  node: ts.ObjectLiteralExpression,
): string | undefined {
  const names = node.properties.flatMap((property): ts.Node[] => {
    if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'name') {
      return [property.initializer]
    }
    if (ts.isSpreadAssignment(property) && ts.isCallExpression(property.expression)) {
      return orderedFieldEntries(module, property.expression)
        .filter(({ name }) => name === 'name')
        .map(({ value }) => value)
    }
    return []
  })
  const name = names.pop()
  return Predicate.isNotNullish(name) && ts.isStringLiteral(name) ? name.text : undefined
}

export const indexToolOperations = (toolOperations: Map<string, Set<string>>): void => {
  Iterable.forEach(expandToFiles(nodePath.join(SRC, 'mcp')), (path): void => {
    const module = sourceModule(path)
    const visit = function visit(node: ts.Node): void {
      if (ts.isObjectLiteralExpression(node)) {
        const name = sourceToolName(module, node)
        const handler = node.properties.find(
          (property) =>
            (ts.isMethodDeclaration(property) || ts.isPropertyAssignment(property)) &&
            ts.isIdentifier(property.name) &&
            property.name.text === 'handler',
        )
        if (Predicate.isNotNullish(name) && Predicate.isNotNullish(handler)) {
          if (toolOperations.has(name)) {
            assert.fail(`Duplicate MCP tool source: ${name}`)
          }
          toolOperations.set(name, domainOperations(module, handler))
        }
      }
      node.forEachChild(visit)
    }
    visit(module.ast)
  })
}
