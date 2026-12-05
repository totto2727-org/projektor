import { eq, isNull, or } from 'drizzle-orm'
import { onTestFinished, describe, expect, test } from 'vite-plus/test'

import type { ServiceCtx } from '#commands/types.ts'
import { listValidatedWikiChanges } from '#commands/wiki-changes.ts'
import { parseWikiFrontmatter } from '#commands/wiki-frontmatter.ts'
import * as apiWiki from '#commands/wiki.ts'
import { schema } from '#db'
import type { MigratedDatabase } from '#db/test/helpers.ts'
import { DataQueryError } from '#services/errors.ts'
import * as wiki from '#services/wiki.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const wikiReadFixture = function wikiReadFixture(): { sqlite: MigratedDatabase; db: D1Database } {
  const { sqlite, db, close } = createTestDatabase()
  onTestFinished(close)
  sqlite.exec(`
	 INSERT INTO workspaces(id,name,slug,created_at) VALUES ('wa','A','alpha',1),('wb','B','beta',1);
	 INSERT INTO users(id,email,name,created_at) VALUES ('u','u@example.com','User',1),('v','v@example.com','Other',1);
	 INSERT INTO projects(id,workspace_id,name,key,created_at,updated_at) VALUES ('pa','wa','Project','PA',1,1),('pb','wb','Foreign','PB',1,1);
	 INSERT INTO wiki_pages(id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags,owners,type,status,verify_interval,project_id,is_template,deleted_at,parent_id) VALUES
	 ('root','wa','root','Alpha','Root content','u','u',1,10,'["ops"]','["u"]','runbook',NULL,NULL,NULL,0,NULL,NULL),
	 ('child','wa','child','Beta','Child content','u','u',1,20,'["ops","dev"]','[]','guide',NULL,1,'pa',0,NULL,'root'),
	 ('template','wa','template','Template','Template content','u','u',1,30,'[]','[]','runbook',NULL,NULL,NULL,1,NULL,NULL),
	 ('trash','wa','trash','Trash','Trash content','u','u',1,40,'[]','[]',NULL,'stale',NULL,NULL,0,50,NULL),
	 ('foreign','wb','foreign','Foreign','Foreign content','u','u',1,50,'[]','[]',NULL,NULL,NULL,'pb',0,NULL,NULL);
	 INSERT INTO wiki_redirects(id,workspace_id,old_slug,page_id,created_at) VALUES ('redirect','wa','old-root','root',1),('bad','wa','cross-tenant','foreign',1);
	 INSERT INTO wiki_revisions(id,page_id,content,author_id,created_at,title,summary) VALUES
	 ('r1','root','Before','u',100,'Old','first'),('r2','root','After','u',100,'New','second'),('rf','foreign','Secret','u',100,'Hidden','foreign');
	 INSERT INTO wiki_drafts(id,workspace_id,page_id,user_id,title,content,updated_at) VALUES ('d','wa','root','u','Draft','Draft text',90);
	`)
  return { sqlite, db }
}

describe('pure wiki reads', () => {
  test('preserves list metadata projection, JSON decoding, filters and template exclusion', async () => {
    const { db } = wikiReadFixture()
    const rows = await runTestEffect(wiki.listWikiPages(db, 'wa'))
    expect(rows.map((row) => row.id)).toStrictEqual(['root', 'child'])
    expect(rows[0]).toStrictEqual({
      id: 'root',
      is_template: false,
      owners: ['u'],
      // oxlint-disable-next-line unicorn/no-null -- The root record has no parent.
      parent_id: null,
      // oxlint-disable-next-line unicorn/no-null -- This workspace-level page belongs to no project.
      project_id: null,
      slug: 'root',
      // oxlint-disable-next-line unicorn/no-null -- This page has no explicit maintenance status.
      status: null,
      tags: ['ops'],
      title: 'Alpha',
      type: 'runbook',
      updated_at: 10,
      // oxlint-disable-next-line unicorn/no-null -- This page has never been verified.
      verified_at: null,
      // oxlint-disable-next-line unicorn/no-null -- An unverified page has no verifier.
      verified_by: null,
      // oxlint-disable-next-line unicorn/no-null -- No verification schedule is configured.
      verify_interval: null,
    })
    await expect(
      runTestEffect(wiki.listWikiPages(db, 'wa', { type: 'guide', tags: ['dev'], parentId: 'root' })),
    ).resolves.toHaveLength(1)
    await expect(runTestEffect(wiki.listWikiPages(db, 'wa', { tags: ['none'] }))).resolves.toStrictEqual([])
    await expect(runTestEffect(wiki.listWikiPages(db, 'wa', { includeTemplates: true }))).resolves.toHaveLength(3)
  })

  test('accepts app-authorized visibility and includes workspace pages only when requested', async () => {
    const { db } = wikiReadFixture()
    const visibility = or(isNull(schema.wikiPages.projectId), eq(schema.wikiPages.projectId, 'other'))
    const visiblePages = await runTestEffect(wiki.listWikiPages(db, 'wa', { visibility }))
    expect(visiblePages.map((page) => page.id)).toStrictEqual(['root'])
    const treeRows = await runTestEffect(
      wiki.listWikiTreeRows(db, 'wa', { projectId: 'pa', includeWorkspacePages: true }),
    )
    expect(treeRows.map((page) => page.id)).toStrictEqual(['root', 'child', 'template'])
    const projectTree = await runTestEffect(wiki.listWikiTreeRows(db, 'wa', { projectId: 'pa' }))
    expect(projectTree.map((row) => row.id)).toStrictEqual(['child'])
  })

  test('resolves id before colliding slug and live pages before redirects, excludes trash and foreign targets', async () => {
    const { db } = wikiReadFixture()
    const result = await runTestEffect(wiki.findWikiPage(db, 'wa', 'old-root'))
    expect(result?.content).toBe('Root content')
    await expect(runTestEffect(wiki.findWikiPage(db, 'wa', 'cross-tenant'))).resolves.toBeUndefined()
    await expect(runTestEffect(wiki.findWikiPage(db, 'wa', 'trash'))).resolves.toBeUndefined()
    await expect(runTestEffect(wiki.findWikiPage(db, 'wa', 'foreign'))).resolves.toBeUndefined()
  })

  test('prefers a live ID to a colliding slug and a live slug to a redirect', async () => {
    const { sqlite, db } = wikiReadFixture()
    sqlite.exec(
      "UPDATE wiki_pages SET slug='new-root' WHERE id='root'; UPDATE wiki_pages SET slug='root' WHERE id='child';",
    )
    const resolvedValue = await runTestEffect(wiki.findWikiPage(db, 'wa', 'root'))
    expect(resolvedValue?.id).toBe('root')
    sqlite.exec("UPDATE wiki_pages SET slug='old-root' WHERE id='child';")
    const page = await runTestEffect(wiki.findWikiPage(db, 'wa', 'old-root'))
    expect(page?.id).toBe('child')
  })
})

describe('wiki absence contracts', () => {
  test('treats an explicit null verification timestamp like an omitted timestamp', () => {
    const omitted = parseWikiFrontmatter('---\ntype: guide\n---\nBody')
    const explicit = parseWikiFrontmatter('---\ntype: guide\nverified_at: null\n---\nBody')
    expect(explicit).toStrictEqual(omitted)
    expect(explicit.verifiedAt).toBeNull()
  })

  test('preserves change-feed null fields without taking deleted metadata from the live page', async () => {
    const { sqlite, db } = wikiReadFixture()
    const ctx: ServiceCtx = { db, kv: inMemoryKV(), r2: inMemoryR2(), workspaceId: 'wa', userId: 'u', role: 'owner' }
    sqlite.exec(`INSERT INTO activity(id,workspace_id,entity_type,entity_id,actor_id,action,diff,created_at) VALUES
      ('live','wa','wiki_page','root','u','updated',NULL,10),
      ('trashed','wa','wiki_page','trash','u','updated',NULL,20),
      ('historical','wa','wiki_page','child','u','deleted','{"slug":"old-child"}',30)`)

    const { changes } = await listValidatedWikiChanges(ctx, { since: 0, limit: 10, watchedOnly: false })
    expect(changes.map(({ id, slug }) => [id, slug])).toStrictEqual([
      ['live', 'root'],
      ['historical', 'old-child'],
    ])
    expect(changes[0]?.projectId).toBeNull()
    expect(changes[0]?.deletedPageIds).toBeNull()
    expect(changes[1]?.projectId).toBeNull()
    expect(changes[1]?.title).toBeNull()
  })

  test('starts link backfills with either an omitted or null cursor and returns null at the end', async () => {
    const { db } = wikiReadFixture()
    const ctx: ServiceCtx = { db, kv: inMemoryKV(), r2: inMemoryR2(), workspaceId: 'wa', userId: 'u', role: 'owner' }
    const start = await apiWiki.backfillWikiLinks(ctx, { pageBudget: 2 })
    expect(start.nextCursor).toStrictEqual({ id: 'child', updatedAt: 20 })
    // oxlint-disable-next-line unicorn/no-null -- The backfill request contract accepts an explicit null start cursor.
    await expect(apiWiki.backfillWikiLinks(ctx, { cursor: null, pageBudget: 2 })).resolves.toStrictEqual(start)
    const end = await apiWiki.backfillWikiLinks(ctx, { cursor: start.nextCursor, pageBudget: 2 })
    expect(end.processed).toBe(1)
    expect(end.nextCursor).toBeNull()
  })
})

describe('wiki maintenance and history', () => {
  test('preserves maintenance/trash/template filtering and pagination without presentation fields', async () => {
    const { db } = wikiReadFixture()
    const stalePages = await runTestEffect(wiki.listStaleWikiPages(db, 'wa', { now: 100, limit: 10, offset: 0 }))
    expect(stalePages.map((page) => page.id)).toStrictEqual(['child'])
    const templates = await runTestEffect(wiki.listWikiTemplates(db, 'wa'))
    expect(templates.map((template) => template.id)).toStrictEqual(['template'])
    const trash = await runTestEffect(wiki.listWikiTrash(db, 'wa', { limit: 10, offset: 0 }))
    expect(trash).toStrictEqual([
      {
        deleted_at: 50,
        id: 'trash',
        // oxlint-disable-next-line unicorn/no-null -- The root record has no parent.
        parent_id: null,
        // oxlint-disable-next-line unicorn/no-null -- This workspace-level page belongs to no project.
        project_id: null,
        slug: 'trash',
        title: 'Trash',
      },
    ])
    await expect(runTestEffect(wiki.listWikiTrash(db, 'wa', { limit: 10, offset: 1 }))).resolves.toStrictEqual([])
  })

  test('orders same-second revisions by rowid and scopes every revision query to the workspace/page', async () => {
    const { db } = wikiReadFixture()
    const revisions = await runTestEffect(wiki.listWikiRevisions(db, 'wa', 'root'))
    expect(revisions.map((revision) => revision.id)).toStrictEqual(['r2', 'r1'])
    await expect(runTestEffect(wiki.getLatestWikiRevisionId(db, 'wa', 'root'))).resolves.toBe('r2')
    await expect(runTestEffect(wiki.getWikiRevision(db, 'wa', { pageId: 'root', id: 'r1' }))).resolves.toStrictEqual({
      author_id: 'u',
      content: 'Before',
      created_at: 100,
      id: 'r1',
      summary: 'first',
      title: 'Old',
    })
  })

  test('isolates revision history from pages in another workspace', async () => {
    const { db } = wikiReadFixture()
    await expect(runTestEffect(wiki.listWikiRevisions(db, 'wa', 'foreign'))).resolves.toStrictEqual([])
    await expect(
      runTestEffect(wiki.getWikiRevision(db, 'wa', { pageId: 'foreign', id: 'rf' })),
    ).resolves.toBeUndefined()
    await expect(runTestEffect(wiki.getLatestWikiRevisionId(db, 'wa', 'foreign'))).resolves.toBeNull()
  })

  test('isolates drafts by workspace, user and page', async () => {
    const { db } = wikiReadFixture()
    await expect(
      runTestEffect(wiki.getWikiDraft(db, { workspaceId: 'wa', pageId: 'root', userId: 'u' })),
    ).resolves.toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- This draft was created without a base revision.
      baseRevisionId: null,
      content: 'Draft text',
      title: 'Draft',
      updatedAt: 90,
    })
    await expect(
      runTestEffect(wiki.getWikiDraft(db, { workspaceId: 'wa', pageId: 'root', userId: 'v' })),
    ).resolves.toBeUndefined()
    await expect(
      runTestEffect(wiki.getWikiDraft(db, { workspaceId: 'wb', pageId: 'root', userId: 'u' })),
    ).resolves.toBeUndefined()
  })

  test('keeps FTS weighting, stable paging, JSON mapping, templates/trash exclusion and permission fragments', async () => {
    const { sqlite, db } = wikiReadFixture()
    sqlite.exec(
      "CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED, workspace_id UNINDEXED, title, content, tags); INSERT INTO wiki_fts(page_id,workspace_id,title,content,tags) SELECT id,workspace_id,title,'needle',tags FROM wiki_pages;",
    )
    const opts = { now: 100, limit: 10, offset: 0, ftsQuery: 'needle*' }
    const rows = await runTestEffect(wiki.searchWiki(db, 'wa', opts))
    expect(rows.map((row) => row.id).toSorted()).toStrictEqual(['child', 'root'])
    expect(rows.find((row) => row.id === 'root')?.owners).toStrictEqual(['u'])
    const restricted = await runTestEffect(
      wiki.searchWiki(db, 'wa', {
        ...opts,
        visibilitySql: { sql: 'p.project_id IS NULL', params: [] },
      }),
    )
    expect(restricted.map((page) => page.id)).toStrictEqual(['root'])
    const noMatch = await runTestEffect(wiki.searchWiki(db, 'wa', { ...opts, tags: ['none'] }))
    expect(noMatch).toStrictEqual([])
    const one = await runTestEffect(wiki.searchWiki(db, 'wa', { ...opts, limit: 1 }))
    const two = await runTestEffect(wiki.searchWiki(db, 'wa', { ...opts, limit: 1, offset: 1 }))
    expect([one[0].id, two[0].id]).toStrictEqual(rows.map((row) => row.id))
  })

  test('is lazy and reports database failures as typed DataQueryError', async () => {
    const { db, sqlite } = wikiReadFixture()
    sqlite.exec('ALTER TABLE wiki_pages RENAME TO unavailable_pages')
    const query = wiki.listWikiPages(db, 'wa')
    await expect(runTestEffect(query)).rejects.toBeInstanceOf(DataQueryError)
  })
})

describe('wiki API collection projections', () => {
  test('keeps API list, template, trash and tree contracts while sharing the DB read', async () => {
    const { db } = wikiReadFixture()
    const ctx: ServiceCtx = { db, kv: inMemoryKV(), r2: inMemoryR2(), workspaceId: 'wa', userId: 'u', role: 'owner' }
    const rows = await runTestEffect(wiki.listWikiPages(db, 'wa'))
    const pages = await runTestEffect(apiWiki.listWikiPages(ctx, {}))
    expect(pages.map(({ url, ...fields }) => [url, fields])).toStrictEqual(
      rows.map((row) => [`/wiki/${row.slug}`, row]),
    )
    await expect(runTestEffect(apiWiki.listWikiTemplates(ctx, {}))).resolves.toStrictEqual([
      {
        id: 'template',
        // oxlint-disable-next-line unicorn/no-null -- This workspace-level page belongs to no project.
        project_id: null,
        slug: 'template',
        title: 'Template',
        type: 'runbook',
        url: '/wiki/template',
      },
    ])
    await expect(runTestEffect(apiWiki.listWikiTrash(ctx, {}))).resolves.toStrictEqual([
      {
        id: 'trash',
        slug: 'trash',
        title: 'Trash',
        // oxlint-disable-next-line unicorn/no-null -- The root record has no parent.
        parent_id: null,
        // oxlint-disable-next-line unicorn/no-null -- This workspace-level page belongs to no project.
        project_id: null,
        deleted_at: 50,
        purgeAfter: 50 + apiWiki.WIKI_TRASH_RETENTION_SECONDS,
      },
    ])
    await expect(runTestEffect(apiWiki.getWikiTree(ctx))).resolves.toStrictEqual([
      {
        children: [
          {
            children: [],
            id: 'child',
            slug: 'child',
            title: 'Beta',
            type: 'guide',
            url: '/wiki/child',
          },
        ],
        id: 'root',
        slug: 'root',
        title: 'Alpha',
        type: 'runbook',
        url: '/wiki/root',
      },
      {
        children: [],
        id: 'template',
        slug: 'template',
        title: 'Template',
        type: 'runbook',
        url: '/wiki/template',
      },
    ])
  })
})

describe('wiki detail and revision commands', () => {
  test('preserves detail redirect extras, revision contracts and API not-found errors', async () => {
    const { db } = wikiReadFixture()
    const ctx: ServiceCtx = { db, kv: inMemoryKV(), r2: inMemoryR2(), workspaceId: 'wa', userId: 'u', role: 'owner' }
    const detail = await runTestEffect(wiki.findWikiPage(db, 'wa', 'root'))
    await expect(apiWiki.getWikiPage(ctx, 'root')).resolves.toStrictEqual({
      ...detail,
      revisionId: 'r2',
      url: '/wiki/root',
      // oxlint-disable-next-line unicorn/no-null -- The wiki API returns null freshness for an unverified page.
      freshness: null,
    })
    await expect(apiWiki.getWikiPage(ctx, 'old-root')).resolves.toHaveProperty('version', 0)
    await expect(runTestEffect(apiWiki.listWikiRevisions(ctx, 'old-root'))).resolves.toStrictEqual(
      await runTestEffect(wiki.listWikiRevisions(db, 'wa', 'root')),
    )
    await expect(runTestEffect(apiWiki.getWikiRevision(ctx, 'old-root', 'r1'))).resolves.toStrictEqual(
      await runTestEffect(wiki.getWikiRevision(db, 'wa', { pageId: 'root', id: 'r1' })),
    )
  })

  test('rejects foreign pages and revisions and compares accessible revisions', async () => {
    const { db } = wikiReadFixture()
    const ctx: ServiceCtx = { db, kv: inMemoryKV(), r2: inMemoryR2(), workspaceId: 'wa', userId: 'u', role: 'owner' }
    await expect(apiWiki.getWikiPage(ctx, 'foreign')).rejects.toMatchObject({
      message: 'Wiki page not found',
    })
    await expect(runTestEffect(apiWiki.getWikiRevision(ctx, 'root', 'rf'))).rejects.toMatchObject({
      message: 'Revision not found',
    })
    await expect(
      runTestEffect(apiWiki.getWikiRevisionDiff(ctx, 'root', 'r1', { against: 'r2' })),
    ).resolves.toStrictEqual({
      diff: '--- base\n+++ current\n@@ -1,1 +1,1 @@\n-Before\n+After',
      from: 'r1',
      to: 'r2',
    })
  })

  test('leaves validation, project authorization and search freshness in the API', async () => {
    const { sqlite, db } = wikiReadFixture()
    const ctx: ServiceCtx = { db, kv: inMemoryKV(), r2: inMemoryR2(), workspaceId: 'wa', userId: 'u', role: 'viewer' }
    const visiblePages = await runTestEffect(apiWiki.listWikiPages(ctx, {}))
    expect(visiblePages.map((page) => page.id)).toStrictEqual(['root'])
    await expect(apiWiki.getWikiPage(ctx, 'child')).rejects.toMatchObject({
      message: 'Wiki page not found',
    })
    await expect(runTestEffect(apiWiki.listWikiPages(ctx, { projectId: 'not-a-uuid' }))).rejects.toMatchObject({
      kind: 'validation',
    })
    sqlite.exec(
      "CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED, workspace_id UNINDEXED, title, content, tags); INSERT INTO wiki_fts(page_id,workspace_id,title,content,tags) SELECT id,workspace_id,title,'needle',tags FROM wiki_pages;",
    )
    await expect(runTestEffect(apiWiki.searchWiki(ctx, { query: 'needle' }))).resolves.toStrictEqual([
      // oxlint-disable-next-line unicorn/no-null -- The wiki API returns null freshness for an unverified page.
      expect.objectContaining({ freshness: null, id: 'root', owners: ['u'], tags: ['ops'] }),
    ])
    await expect(runTestEffect(apiWiki.listStaleWikiPages(ctx, {}))).resolves.toStrictEqual([])
  })

  test('keeps bounded unified diff behavior for unchanged content, contextual hunks and huge pages', () => {
    expect(apiWiki.buildUnifiedDiff).toBe(wiki.buildUnifiedDiff)
    expect(wiki.buildUnifiedDiff('same', 'same')).toBe('')
    expect(wiki.buildUnifiedDiff('one\ntwo\nthree', 'one\nnew\nthree')).toBe(
      '--- base\n+++ current\n@@ -1,3 +1,3 @@\n one\n-two\n+new\n three',
    )
    const huge = Array.from({ length: 1001 }, () => 'old').join('\n')
    expect(wiki.buildUnifiedDiff(huge, huge.replaceAll('old', 'new'))).toContain('@@ -1,1001 +1,1001 @@')
  })
})
