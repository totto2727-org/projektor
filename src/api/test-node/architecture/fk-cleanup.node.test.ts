/*
 * PROJ-923: every foreign key declared with ON DELETE CASCADE / SET NULL must have
 * matching explicit cleanup in the app, because D1 does not guarantee FK actions
 * (PROJ-407, PROJ-918). This test parses root migrations/ for those FKs and checks
 * each against FK_CLEANUP_ALLOWLIST:
 *   - a new FK with no entry fails (add cleanup + an entry — see AGENTS.md);
 *   - a `cleanedBy` entry must point at code that exists and mentions the child table
 *     (snake_case or its drizzle camelCase name);
 *   - an entry for an FK that no longer exists fails (keep the list honest).
 *
 * Runs in node (reads source off disk) — hence the .node.test.ts suffix.
 */

import { describe, expect, test } from '@effect/vitest'
import { Array, Effect, FileSystem, Iterable, Predicate, String } from 'effect'

import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'

import { FK_CLEANUP_ALLOWLIST } from './fk-cleanup-allowlist.ts'
import { paths, readSourceText, runSourceEffect } from './source-files.ts'

const CREATE_TABLE_PATTERN = new RegExp(
  `${asciiCaseInsensitiveSource('create table')}\\s+(?:${asciiCaseInsensitiveSource('if not exists')}\\s+)?[\`"]?(?<name>\\w+)[\`"]?`,
  'u',
)
const ALTER_TABLE_PATTERN = new RegExp(
  `${asciiCaseInsensitiveSource('alter table')}\\s+[\`"]?(?<name>\\w+)[\`"]?\\s+${asciiCaseInsensitiveSource('add')}`,
  'u',
)
const FOREIGN_KEY_PATTERN = new RegExp(
  `[\`"]?\\w+[\`"]?\\s+\\w[^,]*?${asciiCaseInsensitiveSource('references')}\\s+[\`"]?(?<target>\\w+)[\`"]?\\s*\\([^)]*\\)[^,]*?${asciiCaseInsensitiveSource('on delete')}\\s+(?<action>${asciiCaseInsensitiveSource('cascade')}|${asciiCaseInsensitiveSource('set null')})`,
  'gu',
)

const API_SRC = paths.join(import.meta.dirname, '../..')
const MIGRATIONS = paths.join(import.meta.dirname, '../../../../migrations')

const declaredFkActions = async function declaredFkActions(): Promise<Set<string>> {
  const keys = new Set<string>()
  const migrations = await runSourceEffect(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const entries = yield* fs.readDirectory(MIGRATIONS)
      return yield* Effect.forEach(
        entries.filter((file) => file.endsWith('.sql')),
        (file) => readSourceText(paths.join(MIGRATIONS, file)),
      )
    }),
  )
  Iterable.forEach(migrations, (migration): void => {
    const sql = migration.replaceAll(/--[^\n]*/gu, '')
    Iterable.forEach(sql.split(';'), (stmt) => {
      const table = CREATE_TABLE_PATTERN.exec(stmt) ?? ALTER_TABLE_PATTERN.exec(stmt)
      if (!table?.groups) {
        return
      }
      const { name } = table.groups
      Iterable.forEach(stmt.matchAll(FOREIGN_KEY_PATTERN), (match) => {
        if (match.groups) {
          const { action, target } = match.groups
          keys.add(`${name} -> ${target} (${action.toUpperCase()})`)
        }
      })
    })
  })
  return keys
}

const SQL_IMPORT_PATTERN = /^import\s+(?<ident>\w+)\s+from\s+['"](?<rel>\.[^'"]+\.sql)['"]/gmu

/*
 * The source text of a top-level declaration (function or const): from its declaration
 * line up to the next top-level declaration, plus the SQL of any local .sql query
 * modules that declaration references.
 */
const declarationSource = async function declarationSource(ref: string): Promise<string | undefined> {
  const [file, name] = ref.split('#')
  const filePath = paths.join(API_SRC, file)
  const text = await runSourceEffect(readSourceText(filePath).pipe(Effect.orElseSucceed(() => '')))
  if (String.isEmpty(text)) {
    return undefined
  }
  const start = new RegExp(`^(?:export )?(?:async )?(?:function\\s+${name}\\b|const\\s+${name}\\b)`, 'mu').exec(text)
  if (!start) {
    return undefined
  }
  const rest = text.slice(start.index + start[0].length)
  const next = /^(?:export |async function |function |const |let |type |interface )/mu.exec(rest)
  const body = start[0] + (next ? rest.slice(0, next.index) : rest)

  const dir = paths.dirname(filePath)
  const sqlFiles = [...text.matchAll(SQL_IMPORT_PATTERN)]
    .filter((match) => Boolean(match.groups && new RegExp(`\\b${match.groups.ident}\\b`, 'u').test(body)))
    .map((match) => paths.join(dir, match.groups?.rel ?? ''))
  if (Array.isArrayEmpty(sqlFiles)) {
    return body
  }
  const sqlTexts = await Promise.all(
    sqlFiles.map(async (sqlPath) => runSourceEffect(readSourceText(sqlPath).pipe(Effect.orElseSucceed(() => '')))),
  )
  return [body, ...sqlTexts].join('\n')
}

const camel = function camel(snake: string): string {
  return snake.replaceAll(/_(?<letter>[a-z])/gu, (_match, letter: string) => letter.toUpperCase())
}

const cleanupProblems = async (key: string, refs: string[]): Promise<string[]> => {
  const [child] = key.split(' -> ')
  const sources = await Promise.all(refs.map(async (ref) => ({ ref, src: await declarationSource(ref) })))
  const problems = sources.filter(({ src }) => Predicate.isNullish(src)).map(({ ref }) => `${key}: ${ref} not found`)
  if (
    !sources.every(
      ({ src }) =>
        Predicate.isNotNullish(src) && (src.includes(child) || new RegExp(`\\b${camel(child)}\\b`, 'u').test(src)),
    )
  ) {
    problems.push(`${key}: not every one of ${refs.join(', ')} mentions ${child}`)
  }
  return problems
}

describe('covers PROJ-923: FK ON DELETE actions have explicit app cleanup', async () => {
  const declared = await declaredFkActions()

  test('parses the migrations (sanity)', () => {
    expect(declared.size).toBeGreaterThan(50)
    expect(declared.has('issue_comments -> issues (CASCADE)')).toBe(true)
  })

  test('every FK with ON DELETE has an allowlist entry', () => {
    const missing = [...declared].filter((declarationKey) => !(declarationKey in FK_CLEANUP_ALLOWLIST))

    expect(
      missing,
      "New FK with ON DELETE: D1 won't reliably run it. Clean up explicitly in the parent's delete path and add an entry to fk-cleanup-allowlist.ts (AGENTS.md: 'Deletes never rely on FK cascades').",
    ).toStrictEqual([])
  })

  test("no allowlist entry for an FK that doesn't exist", () => {
    expect(Object.keys(FK_CLEANUP_ALLOWLIST).filter((key) => !declared.has(key))).toStrictEqual([])
  })

  const cleanupReferences = Object.entries(FK_CLEANUP_ALLOWLIST).flatMap(([key, entry]) =>
    'cleanedBy' in entry ? [{ key, refs: entry.cleanedBy }] : [],
  )

  test('every cleanedBy reference exists and mentions the child table', async () => {
    const results = await Promise.all(cleanupReferences.map(async ({ key, refs }) => cleanupProblems(key, refs)))
    const problems = results.flat()

    expect(problems).toStrictEqual([])
  })
})
