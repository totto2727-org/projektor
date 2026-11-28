import { BrowserCrypto } from '@effect/platform-browser'
import { Crypto, Effect } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { prepareQuery } from './sql.ts'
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

/*
 * PROJ-491 (R9): seeds the built-in templates (runbook, adr, spec) for a newly created
 * workspace, under a "Templates" parent page (slugged "page-templates" — see
 * RESERVED_WIKI_SLUGS) — same content the 0047 migration backfills
 * for pre-existing workspaces (kept in sync by hand, same as seedDefaultTaskTypes/0016 for
 * task types). Authored as the workspace's creator (the only user guaranteed to exist yet).
 */
export const buildDefaultWikiTemplateStatements = Effect.fn('buildDefaultWikiTemplateStatements')(function* (
  db: D1Database,
  workspaceId: string,
  userId: string,
) {
  const orm = drizzle(db, { schema })
  const now = currentEpochSeconds()

  const cryptoService = yield* Crypto.Crypto.pipe(Effect.provide(BrowserCrypto.layer))
  const parentId = yield* cryptoService.randomUUIDv4()
  const insertTemplateParent = orm.insert(schema.wikiPages)
  const parentValues = fieldsInOrder([
    ['id', parentId],
    // PROJ-816
    ['searchRowid', newSearchRowid()],
    ['workspaceId', workspaceId],
    ['slug', 'page-templates'],
    ['title', 'Templates'],
    ['titleFold', foldWikiTitle('Templates')],
    ['content', ''],
    ['createdById', userId],
    ['updatedById', userId],
    ['createdAt', now],
    ['updatedAt', now],
  ])
  const statements: D1PreparedStatement[] = [
    prepareQuery(db, insertTemplateParent.values(parentValues).toSQL()),
    /*
     * PROJ-522: unlike the three templates below (search-excluded by is_template=0/1),
     * this parent page is a real browsable, non-template page — it needs the same
     * wiki_fts mirror row every other write path maintains (reindexWikiFts), or it's
     * invisible to search_wiki until someone happens to edit it.
     */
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
        const insertTemplate = orm.insert(schema.wikiPages)
        const templateValues = fieldsInOrder([
          ['id', yield* cryptoService.randomUUIDv4()],
          // PROJ-816
          ['searchRowid', newSearchRowid()],
          ['workspaceId', workspaceId],
          ['slug', template.slug],
          ['title', template.title],
          ['titleFold', foldWikiTitle(template.title)],
          ['content', content],
          ['parentId', parentId],
          ['createdById', userId],
          ['updatedById', userId],
          ['createdAt', now],
          ['updatedAt', now],
          ['type', template.type],
          ['status', 'draft'],
          ['isTemplate', true],
        ])
        statements.push(prepareQuery(db, insertTemplate.values(templateValues).toSQL()))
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
