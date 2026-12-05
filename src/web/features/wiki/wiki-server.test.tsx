import { Iterable, Effect } from 'effect'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, assert, describe, expect, test, vi } from 'vite-plus/test'
import type { MockInstance } from 'vite-plus/test'

import { resetProvisioningCacheForTests } from '#commands/provisioning.ts'
import type { ServiceCtx } from '#commands/types.ts'
import { discardWikiDraft, saveWikiDraft } from '#commands/wiki-drafts.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import type * as AttachmentActions from '@/attachment-actions.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'
import { renderedComponent } from '@/test/rendered-component.ts'

import { renderWiki } from './server.tsx'
import { WikiPageClient } from './wiki-page-client.tsx'
import type { WikiSeed } from './wiki-page-model.ts'

vi.mock(import('./actions.ts'), () => ({}))
vi.mock(import('@/attachment-actions.ts'), () => ({
  uploadAttachment: vi.fn<typeof AttachmentActions.uploadAttachment>(),
  uploadInlineImage: vi.fn<typeof AttachmentActions.uploadInlineImage>(),
}))
vi.mock(import('@effront/core/query'), () => ({
  query: () => {
    assert.fail('No client bootstrap during SSR')
  },
}))

const workspace = { id: 'workspace', name: 'Team', slug: 'team', role: 'member' as const }
const project = {
  id: 'allowed',
  workspace_id: 'workspace',
  workspace_slug: 'team',
  workspace_name: 'Team',
  name: 'Allowed',
  key: 'ALLOW',
  slug: 'allowed',
  role: 'member' as const,
  description: 'Allowed project',
  open_issue_count: 0,
  backlog_issue_count: 0,
  // oxlint-disable-next-line unicorn/no-null -- An active project has an explicit NULL archive timestamp.
  archived_at: null,
  created_at: 1,
  updated_at: 1,
}
const scope: RequestScope = {
  user: { id: 'user', name: 'Alice', email: 'alice@example.test' },
  workspaces: [workspace],
  projects: [project],
  selection: { kind: 'workspace', workspace },
}
const initialData = function initialData(rendered: ReactElement): WikiSeed {
  return renderedComponent(rendered, WikiPageClient).props.initial
}

const databases: ReturnType<typeof createTestDatabase>[] = []
type WikiFixture = ReturnType<typeof createTestDatabase> & {
  calls: MockInstance<typeof fetch>
  ctx: ServiceCtx
  effect: (path?: string, slug?: string) => Effect.Effect<ReactElement, PageFailure>
}
const fixture = async function fixture(currentScope: RequestScope = scope): Promise<WikiFixture> {
  resetAuthCachesForTests()
  resetProvisioningCacheForTests()
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
		INSERT INTO workspaces (id,name,slug,created_at) VALUES ('workspace','Team','team',1),('other','Other','other',1);
		UPDATE workspaces SET brand='{"displayName":"Acme"}' WHERE id='workspace';
		INSERT INTO users (id,email,name,created_at) VALUES ('user','alice@example.test','Alice',1),('other-user','other@example.test','Other',1);
		INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace','user','member',1);
		INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
		 ('allowed','workspace','Allowed','ALLOW','allowed',1,1),('hidden','workspace','Hidden','HIDE','hidden',1,1),('foreign','other','Foreign','FOREIGN','foreign',1,1);
		INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('group','workspace','Readers',1);
		INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('group','user','user',1);
		INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('group','allowed','member');
		INSERT INTO wiki_pages (id,workspace_id,slug,title,content,parent_id,project_id,created_by_id,updated_by_id,created_at,updated_at,type,tags,status,verified_at,verify_interval) VALUES
		 ('page','workspace','guide','Guide','## Initial body\n\nLoaded on the **server**.',NULL,NULL,'user','user',1,1,'guide','["docs"]',NULL,NULL,NULL),
		 ('child','workspace','child','Child','Guide child','page',NULL,'user','user',1,1,NULL,'[]',NULL,NULL,NULL),
		 ('visible-page','workspace','allowed-guide','Allowed Guide','Guide allowed',NULL,'allowed','user','user',1,1,NULL,'[]','current',1,1),
		 ('hidden-page','workspace','hidden-guide','Hidden Guide','Guide hidden',NULL,'hidden','user','user',1,1,NULL,'[]',NULL,NULL,NULL),
		 ('foreign-page','other','guide','Foreign Guide','Other tenant',NULL,'foreign','user','user',1,1,NULL,'[]',NULL,NULL,NULL);
		INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at) VALUES ('rev','page','Body','user',1),('rev-new','page','Initial body','user',1);
		INSERT INTO wiki_drafts (id,workspace_id,user_id,page_id,title,content,base_revision_id,updated_at) VALUES
		 ('draft','workspace','user','page','My draft','Personal body','rev-new',3),('other-draft','workspace','other-user','page','Private','Not Alice','rev',4);
		INSERT INTO attachments (id,workspace_id,r2_key,filename,content_type,size,entity_type,entity_id,created_by_id,created_at) VALUES ('attachment','workspace','a','guide.txt','text/plain',4,'wiki_page','page','user',1);
		CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED,workspace_id UNINDEXED,title,content,tags);
		INSERT INTO wiki_fts (page_id,workspace_id,title,content,tags) SELECT id,workspace_id,title,content,tags FROM wiki_pages;
	`)
  const calls = vi.spyOn(globalThis, 'fetch')
  const request = new Request('https://app.test/wiki/guide')
  const env = testEnvironment(database.db, 'alice@example.test')
  const services = await runTestEffect(makeRequestServices(request, env))
  const authenticated = await runTestEffect(services.scope({ workspaceHint: 'team' }))
  expect(authenticated.user.id).toBe(currentScope.user.id)
  const effect = (path = 'https://app.test/wiki/guide', slug = 'guide'): Effect.Effect<ReactElement, PageFailure> =>
    renderWiki(currentScope, new URL(path), { slug }).pipe(Effect.provideService(RequestServices, services))
  return {
    ...database,
    calls,
    effect,
    ctx: {
      db: database.db,
      kv: env.KV,
      r2: env.R2,
      workspaceId: workspace.id,
      userId: authenticated.user.id,
      role: workspace.role,
    },
  }
}

const closeDatabases = (): void => {
  Iterable.forEach(databases.splice(0), (database) => {
    database.close()
  })
}

describe('wiki direct request-owned queries', () => {
  afterEach(closeDatabases)

  test('reopens editing with the current personal draft head, including after legacy scratch and discard', async () => {
    const testFixture = await fixture()
    const reopen = async (): Promise<WikiSeed> =>
      initialData(await runTestEffect(testFixture.effect('https://app.test/wiki/guide/edit')))
    const initial = await reopen()
    // oxlint-disable-next-line unicorn/no-null -- Legacy drafts have explicit null revision in the SSR payload.
    expect(initial).toMatchObject({ draftRevision: null, draft: { content: 'Personal body' } })
    const { ctx } = testFixture
    const first = await runTestEffect(
      saveWikiDraft(ctx, 'guide', {
        title: 'Draft A',
        content: 'A',
        expectedDraftRevision: initial.draftRevision,
      }),
    )
    const next = await reopen()
    expect(next).toMatchObject({ draftRevision: first.revision, draft: { content: 'A' } })
    const discarded = await runTestEffect(discardWikiDraft(ctx, 'guide', { expectedDraftRevision: next.draftRevision }))
    const empty = await reopen()
    // oxlint-disable-next-line unicorn/no-null -- Reopening after discard returns a null draft together with its new head.
    expect(empty).toMatchObject({ draft: null, draftRevision: discarded.revision })
    const saved = await runTestEffect(
      saveWikiDraft(ctx, 'guide', {
        title: 'Fresh edit',
        content: 'B',
        expectedDraftRevision: empty.draftRevision,
      }),
    )
    const fresh = await reopen()
    expect(fresh).toMatchObject({ draftRevision: saved.revision, draft: { content: 'B', title: 'Fresh edit' } })
  })

  test('is lazy, preserves real SSR HTML and ToC, tree shaping, revision pointer and user-only draft without wiki HTTP', async () => {
    const testFixture = await fixture()
    const effect = testFixture.effect('https://app.test/wiki/guide?workspace=team&slug=untrusted-hint')
    expect(testFixture.calls).not.toHaveBeenCalled()
    const rendered = await runTestEffect(effect)
    const initial = initialData(rendered)
    expect(initial).toMatchObject({
      page: {
        // oxlint-disable-next-line unicorn/no-null -- The SSR page has explicit null freshness without a schedule.
        freshness: null,
        id: 'page',
        // oxlint-disable-next-line unicorn/no-null -- The SSR workspace page has an explicit null project ID.
        project_id: null,
        revisionId: 'rev-new',
      },
      draft: { content: 'Personal body', title: 'My draft' },
    })
    expect({
      attachments: initial.attachments,
      children: initial.tree.find((node) => node.id === 'page')?.children.map((node) => node.id),
      hidden: initial.tree.some((node) => node.id === 'hidden-page'),
    }).toStrictEqual({
      attachments: [{ contentType: 'text/plain', createdAt: 1, filename: 'guide.txt', id: 'attachment', size: 4 }],
      children: ['child'],
      hidden: false,
    })
    const html = renderToStaticMarkup(rendered)
    expect({
      body: html.includes('Loaded on the <strong>server</strong>.'),
      title: html.includes('Guide - Acme Wiki'),
      anchor: html.includes('initial-body'),
    }).toStrictEqual({ body: true, title: true, anchor: true })
    expect(testFixture.calls).not.toHaveBeenCalled()
  })
})

describe('wiki authorized SSR reads', () => {
  afterEach(closeDatabases)

  test.each(['owner', 'admin', 'member'])(
    'reads an existing archived page with the same grant policy as ServerFns for %s',
    async (role) => {
      const testFixture = await fixture()
      testFixture.sqlite
        .prepare('UPDATE workspace_members SET role=? WHERE workspace_id=? AND user_id=?')
        .run(role, 'workspace', 'user')
      testFixture.sqlite.exec("UPDATE projects SET archived_at=99 WHERE id='allowed'")
      const initial = initialData(
        await runTestEffect(testFixture.effect('https://app.test/wiki/allowed-guide', 'allowed-guide')),
      )
      expect(initial.page).toMatchObject({ id: 'visible-page', project_id: 'allowed' })
    },
  )

  test('does not widen archived page visibility to an ungranted member', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec("UPDATE projects SET archived_at=99 WHERE id='allowed'; DELETE FROM group_project_grants")
    await expect(
      runTestEffect(testFixture.effect('https://app.test/wiki/allowed-guide', 'allowed-guide')),
    ).rejects.toMatchObject({ status: 404 })
  })

  test('disables autosave after an actual optional draft query failure', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec('DROP TABLE wiki_drafts')
    const rendered = await runTestEffect(testFixture.effect('https://app.test/wiki/guide/edit'))
    const initial = initialData(rendered)
    expect(initial.draftStatus).toBe('failed')
    expect(initial.page?.content).toContain('server')
  })

  test('rejects a fetched project page outside the authorized catalog before loading lookup data', async () => {
    const testFixture = await fixture()
    await expect(
      runTestEffect(testFixture.effect('https://app.test/wiki/hidden-guide', 'hidden-guide')),
    ).rejects.toMatchObject({ status: 404 })
    expect(testFixture.calls).not.toHaveBeenCalled()
  })

  test('applies the existing FTS and browse visibility policy with workspace pages and computed freshness', async () => {
    const testFixture = await fixture()
    const rendered = await runTestEffect(testFixture.effect('https://app.test/wiki?q=Guide', ''))
    const initial = initialData(rendered)
    expect(initial.searchResults.map((page) => page.id).toSorted()).toStrictEqual(['child', 'page', 'visible-page'])
    expect(initial.searchResults.find((page) => page.id === 'visible-page')?.freshness).toStrictEqual({
      staleSince: 86_401,
      state: 'stale',
    })
    expect(initial.stalePages.map((page) => page.id)).toStrictEqual(['visible-page'])
  })

  test('omits archived pages from workspace Wiki browsing and search without hiding workspace pages', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec("UPDATE projects SET archived_at=99 WHERE id='allowed'")
    const rendered = await runTestEffect(testFixture.effect('https://app.test/wiki?scope=workspace&q=Guide', ''))
    const initial = initialData(rendered)
    expect(initial.tree.map((page) => page.id)).toStrictEqual(['page'])
    expect(initial.searchResults.map((page) => page.id).toSorted()).toStrictEqual(['child', 'page'])
    expect(initial.stalePages).toStrictEqual([])
  })

  test('retains explicit project scope plus workspace pages and validates bounded filters', async () => {
    const testFixture = await fixture({ ...scope, selection: { kind: 'project', workspace, project } })
    const rendered = await runTestEffect(testFixture.effect('https://app.test/wiki?type=guide&tags=docs&q=Guide', ''))
    const initial = initialData(rendered)
    expect(initial.projectId).toBe('allowed')
    expect(initial.filteredPages.map((page) => page.id)).toStrictEqual(['page'])
    expect(initial.searchResults.map((page) => page.id)).toStrictEqual(['page'])
    await expect(runTestEffect(testFixture.effect('https://app.test/wiki?status=invalid', ''))).rejects.toMatchObject({
      status: 400,
    })
    const tags = Array.from({ length: 51 }, (_value, index) => `tag${index}`).join(',')
    await expect(runTestEffect(testFixture.effect(`https://app.test/wiki?tags=${tags}`, ''))).rejects.toMatchObject({
      status: 400,
    })
  })

  test('does not infer an unselected workspace from a lone membership', async () => {
    const testFixture = await fixture({
      ...scope,
      selection: { kind: 'selection-required', target: 'workspace', reason: 'ambiguous' },
    })
    const html = renderToStaticMarkup(await runTestEffect(testFixture.effect()))
    expect(html).toContain('Choose a workspace')
    expect(testFixture.calls).not.toHaveBeenCalled()
  })
})
