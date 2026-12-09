import { Effect } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { SQLITE_TRUE } from '#db'

import { foldWikiTitle } from './wiki-links.ts'
import { newSearchRowid } from './wiki-page-search-rowid.ts'

const DEFAULT_WIKI_TEMPLATES: { slug: string; title: string; type: string; body: string }[] = [
  fieldsInOrder([
    ['slug', 'templates-runbook'],
    ['title', 'Runbook Template'],
    ['type', 'runbook'],
    [
      'body',
      [
        '# Runbook: [Title]',
        '',
        '## Purpose',
        '',
        'What this runbook is for and when to use it.',
        '',
        '## Preconditions',
        '',
        '-',
        '',
        '## Steps',
        '',
        '1.',
        '2.',
        '3.',
        '',
        '## Rollback',
        '',
        '## Verification',
        '',
      ].join('\n'),
    ],
  ]),
  fieldsInOrder([
    ['slug', 'templates-adr'],
    ['title', 'ADR Template'],
    ['type', 'adr'],
    [
      'body',
      [
        '# ADR NNNN: [Title]',
        '',
        '## Status',
        '',
        'Proposed',
        '',
        '## Context',
        '',
        '## Decision',
        '',
        '## Consequences',
        '',
      ].join('\n'),
    ],
  ]),
  fieldsInOrder([
    ['slug', 'templates-spec'],
    ['title', 'Spec Template'],
    ['type', 'spec'],
    [
      'body',
      [
        '# [Feature] Spec',
        '',
        '## Problem',
        '',
        '## Goals',
        '',
        '## Non-goals',
        '',
        '## Design',
        '',
        '## Open questions',
        '',
      ].join('\n'),
    ],
  ]),
]

export const buildDefaultWikiTemplateStatements = Effect.fn('buildDefaultWikiTemplateStatements')(function* (
  db: D1Database,
  workspaceId: string,
  userId: string,
) {
  const now = currentEpochSeconds()
  const cryptoService = yield* SecureRandom.SecureRandom
  const parentId = yield* cryptoService.uuidV4()

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO wiki_pages (
          id, search_rowid, workspace_id, slug, title, title_fold, content,
          created_by_id, updated_by_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        parentId,
        yield* newSearchRowid(),
        workspaceId,
        'page-templates',
        'Templates',
        foldWikiTitle('Templates'),
        '',
        userId,
        userId,
        now,
        now,
      ),
    db
      .prepare(
        `INSERT INTO wiki_fts (rowid, page_id, workspace_id, title, content, tags)
			 VALUES ((SELECT search_rowid FROM wiki_pages WHERE id = ?), ?, ?, ?, ?, ?)`,
      )
      .bind(parentId, parentId, workspaceId, 'Templates', '', ''),
  ]

  yield* Effect.forEach(
    DEFAULT_WIKI_TEMPLATES,
    (template) =>
      Effect.gen(function* () {
        const content = `---\ntype: ${template.type}\nstatus: draft\ntemplate: true\n---\n${template.body}`
        statements.push(
          db
            .prepare(
              `INSERT INTO wiki_pages (
                id, search_rowid, workspace_id, slug, title, title_fold, content,
                parent_id, created_by_id, updated_by_id, created_at, updated_at,
                type, status, is_template
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              yield* cryptoService.uuidV4(),
              yield* newSearchRowid(),
              workspaceId,
              template.slug,
              template.title,
              foldWikiTitle(template.title),
              content,
              parentId,
              userId,
              userId,
              now,
              now,
              template.type,
              'draft',
              SQLITE_TRUE,
            ),
        )
      }),
    { discard: true },
  )
  return statements
})

export const seedDefaultWikiTemplates = Effect.fn('seedDefaultWikiTemplates')(function* (
  db: D1Database,
  workspaceId: string,
  userId: string,
) {
  const statements = yield* buildDefaultWikiTemplateStatements(db, workspaceId, userId)
  yield* Effect.promise(async () => db.batch(statements))
})
