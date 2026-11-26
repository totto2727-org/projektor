/*
 * PROJ-837: every exported service operation that takes a project-scoped entity id
 * must reach the central access guard (services/access.ts) — directly, or through a
 * helper that does.
 *
 * Why: PROJ-792 (share links), 794, 818 and 822 were all the same bug — a service
 * that hand-rolled its project check and forgot it, or never had one. A per-service
 * review can't keep up with the number of services; this test makes "forgot the
 * guard" a build failure instead of a security report.
 *
 * How it works (static, TypeScript compiler API, no execution):
 *   1. Parse every src/services/commands/*.ts file.
 *   2. Build a call graph of top-level functions, resolving `./x` imports across files.
 *   3. A function is GUARDED if it calls a guard from services/access.ts, or calls
 *      (transitively) a function that is guarded.
 *   4. An exported function is a TARGET if its first parameter is `ctx` and another
 *      parameter names a project-scoped entity (issueId, projectId, pageId, …; or a
 *      bare `id`/`slug` in a project-scoped domain file).
 *   5. Every target must be guarded, or be listed in ALLOWLIST with a reason.
 *
 * Known limitation: operations that take `input: unknown` and parse the id out of it
 * are not detected by parameter name. PROJ-896 moves this onto the operation
 * registry's `projectScoped` flag, which removes the heuristic.
 *
 * This runs in node (reads source off disk) — hence the .node.test.ts suffix.
 */

import { readdir, readFile } from 'node:fs/promises'
import nodePath from 'node:path'

import { Iterable, Predicate } from 'effect'
import * as ts from 'typescript/unstable/ast'
import { createVirtualFileSystem } from 'typescript/unstable/fs'
import { API } from 'typescript/unstable/sync'
import { describe, expect, test } from 'vite-plus/test'

import { ACCESS_GUARD_ALLOWLIST } from './access-guard-allowlist.ts'

const SERVICES = nodePath.join(import.meta.dirname, '..', '..', '..', 'services', 'commands')

/** Exports of services/access.ts that actually decide access (not pure predicates). */
const GUARDS = new Set([
  'assertProjectAccess',
  'hasProjectAccess',
  'visibleProjectFilter',
  'requireProjectAccess',
  'effectiveProjectRole',
  'visibleProjectPredicate',
  'visibleProjectSqlFragment',
  'visibleProjectIds',
])

const ENTITY_PARAM = /^(?:issueId|projectId|sprintId|pageId|wikiPageId|parentId|issueRef)$/u
const GENERIC_ID_PARAM = /^(?:id|idOrSlug|slug|pageIdOrSlug|ref)$/u
const PROJECT_SCOPED_FILES = new Set([
  'issues',
  'sprints',
  'wiki',
  'wiki-drafts',
  'wiki-watchers',
  'wiki-links',
  'wiki-export',
  'projects',
  'share',
  'comments',
  'issue-links',
])

interface FnInfo {
  file: string
  name: string
  exported: boolean
  params: string[]
  // Resolved keys "file:name", or "guard:<name>"
  calls: string[]
}

const paramName = function paramName(parameter: ts.ParameterDeclaration): string {
  return ts.isIdentifier(parameter.name) ? parameter.name.text : ''
}

const collect = async function collect(): Promise<Map<string, FnInfo>> {
  const fns = new Map<string, FnInfo>()
  const entries = await readdir(SERVICES)
  const files = entries.filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))

  // TS7 parses through its public API session, not the version-only root export.
  // Explicit roots retain the original source coverage without resolving dependencies.
  const configFile = nodePath.join(SERVICES, 'tsconfig.access-guard.json')
  const sources = Object.fromEntries(
    await Promise.all(
      files.map(async (file) => {
        const path = nodePath.join(SERVICES, file)
        return [path, await readFile(path, 'utf8')] as const
      }),
    ),
  )
  const api = new API({
    fs: createVirtualFileSystem({
      ...sources,
      [configFile]: JSON.stringify({
        compilerOptions: { target: 'esnext', noLib: true, noResolve: true, types: [] },
        files: Object.keys(sources),
      }),
    }),
  })
  try {
    const snapshot = api.updateSnapshot({ openProjects: [configFile] })
    const project = snapshot.getProject(configFile)
    if (!project) {
      throw new Error(`Could not load architecture sources: ${configFile}`)
    }

    Iterable.forEach(files, (fileName) => {
      const file = fileName.replace(/\.ts$/u, '')
      const src = project.program.getSourceFile(nodePath.join(SERVICES, fileName))
      if (!src) {
        throw new Error(`Could not parse architecture source: ${fileName}`)
      }

      // Import name → "file:name" (or "guard:name" for access.ts guards)
      const imports = new Map<string, string>()
      const locals: { name: string; node: ts.Node; exported: boolean; params: string[] }[] = []

      Iterable.forEach(src.statements, (stmt) => {
        if (
          ts.isImportDeclaration(stmt) &&
          ts.isStringLiteral(stmt.moduleSpecifier) &&
          stmt.moduleSpecifier.text.startsWith('./')
        ) {
          const from = stmt.moduleSpecifier.text.slice(2).replace(/\.ts$/u, '')
          const named = stmt.importClause?.namedBindings
          if (named && ts.isNamedImports(named)) {
            Iterable.forEach(named.elements, (el) => {
              const orig = (el.propertyName ?? el.name).text
              imports.set(el.name.text, from === 'access' && GUARDS.has(orig) ? `guard:${orig}` : `${from}:${orig}`)
            })
          }
        }
        const exported =
          (ts.isFunctionDeclaration(stmt) || ts.isVariableStatement(stmt)) &&
          stmt.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true
        if (ts.isFunctionDeclaration(stmt) && stmt.name) {
          locals.push({
            name: stmt.name.text,
            node: stmt,
            exported,
            params: stmt.parameters.map(paramName),
          })
        } else if (ts.isVariableStatement(stmt)) {
          Iterable.forEach(stmt.declarationList.declarations, (declaration) => {
            if (
              ts.isIdentifier(declaration.name) &&
              declaration.initializer &&
              (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer))
            ) {
              locals.push({
                name: declaration.name.text,
                node: declaration.initializer,
                exported,
                params: declaration.initializer.parameters.map(paramName),
              })
            }
          })
        }
      })

      const localNames = new Set(locals.map((local) => local.name))
      Iterable.forEach(locals, (local) => {
        const calls: string[] = []
        const visit = (node: ts.Node): void => {
          // Any reference counts (call, or passed as a callback / predicate).
          if (ts.isIdentifier(node) && node !== (local.node as ts.FunctionDeclaration).name) {
            const id = node.text
            const imported = imports.get(id)
            if (file === 'access' && GUARDS.has(id)) {
              calls.push(`guard:${id}`)
            } else if (localNames.has(id)) {
              calls.push(`${file}:${id}`)
            } else if (Predicate.isString(imported)) {
              calls.push(imported)
            }
          }
          node.forEachChild(visit)
        }
        local.node.forEachChild(visit)
        fns.set(`${file}:${local.name}`, {
          file,
          name: local.name,
          exported: local.exported,
          params: local.params,
          calls,
        })
      })
    })
    return fns
  } finally {
    api.close()
  }
}

const guardedSet = function guardedSet(fns: Map<string, FnInfo>): Set<string> {
  const guarded = new Set<string>()
  Iterable.forEach(GUARDS, (guard) => {
    guarded.add(`access:${guard}`)
  })
  let changed = true
  const addGuarded = function addGuarded([key, fn]: [string, FnInfo]): void {
    if (guarded.has(key)) {
      return
    }
    if (fn.calls.some((call) => call.startsWith('guard:') || guarded.has(call))) {
      guarded.add(key)
      changed = true
    }
  }
  while (changed) {
    changed = false
    Iterable.forEach(fns, addGuarded)
  }
  return guarded
}

const isTarget = function isTarget(fn: FnInfo): boolean {
  if (!fn.exported || fn.file === 'access') {
    return false
  }
  if (fn.params[0] !== 'ctx') {
    return false
  }
  const rest = fn.params.slice(1)
  if (rest.some((parameter) => ENTITY_PARAM.test(parameter))) {
    return true
  }
  return PROJECT_SCOPED_FILES.has(fn.file) && rest.some((parameter) => GENERIC_ID_PARAM.test(parameter))
}

describe('covers PROJ-837: project-scoped service operations reach the access guard', async () => {
  const fns = await collect()
  const guarded = guardedSet(fns)
  const targets = [...fns.entries()].filter(([, fn]) => isTarget(fn))

  test("finds the operations it is meant to police (the heuristic isn't silently empty)", () => {
    expect(targets.length).toBeGreaterThan(20)
    expect(targets.map(([targetKey]) => targetKey)).toContain('share:createShareToken')
  })

  test('every target calls the guard, directly or through a helper', () => {
    const unguarded = targets
      .filter(([key]) => !guarded.has(key) && !(key in ACCESS_GUARD_ALLOWLIST))
      .map(([key]) => key)
      .toSorted()
    // Call assertProjectAccess/hasProjectAccess (or a helper that does) for each unguarded service.
    // Document genuinely safe exceptions in access-guard-allowlist.ts.
    expect(unguarded).toStrictEqual([])
  })

  test('allowlist entries are live: each names a real target that is still unguarded', () => {
    const stale = Object.keys(ACCESS_GUARD_ALLOWLIST).filter((key) => {
      const fn = fns.get(key)
      return !fn || !isTarget(fn) || guarded.has(key)
    })
    expect(stale, 'Remove these allowlist entries — they no longer need an exception').toStrictEqual([])
  })

  test('regression: share create/revoke are guarded (PROJ-792)', () => {
    expect(guarded.has('share:createShareToken')).toBe(true)
    expect(guarded.has('share:revokeShareToken')).toBe(true)
  })
})
