// oxlint-disable-next-line rules/no-node-imports -- The test adapter binds native SQLite values, including bigint and ArrayBuffer views. This type import is erased.
import type { SQLInputValue } from 'node:sqlite'

import { Array, Iterable } from 'effect'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { ConflictError, NotFoundError } from '#commands/errors.ts'
import { deleteProject } from '#commands/projects.ts'
import type { ServiceCtx } from '#commands/types.ts'
import {
  beginWikiDraftPublish,
  discardWikiDraft,
  finishWikiDraftPublish,
  readWikiDraftState,
  saveWikiDraft,
  deleteWikiDraftsForPages,
} from '#commands/wiki-drafts.ts'
import { deleteWorkspace } from '#commands/workspaces.ts'
import { migratedDb, readMigration } from '#db/test/helpers.ts'
import { runTestEffect } from '#tests/run-effect.ts'

const databases: ReturnType<typeof migratedDb>[] = []
const fixture = function fixture() {
  const sqlite = migratedDb()
  databases.push(sqlite)
  sqlite.exec(`
    INSERT INTO workspaces(id,name,slug,created_at) VALUES ('w','Workspace','workspace',1);
    INSERT INTO users(id,email,name,created_at) VALUES ('u','u@test.local','User',1),('other','other@test.local','Other',1);
    INSERT INTO wiki_pages(id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at)
      VALUES ('page','w','guide','Published','Published content','u','u',1,1);
  `)
  const prepare = function prepare(query: string, bindings: SQLInputValue[] = []) {
    return {
      all: async () => ({ success: true, results: sqlite.prepare(query).all(...bindings), meta: {} }),
      bind: (...values: SQLInputValue[]) => prepare(query, values),
      first: async () => sqlite.prepare(query).get(...bindings) ?? null,
      raw: async () => {
        const statement = sqlite.prepare(query)
        statement.setReturnArrays(true)
        return statement.all(...bindings)
      },
      run: async () => ({
        success: true,
        results: [],
        meta: { changes: Number(sqlite.prepare(query).run(...bindings).changes) },
      }),
    }
  }
  // D1 batches execute atomically. Use a real SQLite transaction rather than a
  // Promise.all facade so failed scratch writes exercise the head rollback too.
  const db = {
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      sqlite.exec('BEGIN')
      try {
        const results = Array.isArrayEmpty(statements)
          ? []
          : await globalThis.Array.fromAsync(statements.values().map(async (statement) => statement.all()))
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
    prepare,
  } as unknown as D1Database
  const ctx = {
    db,
    kv: { delete: vi.fn<KVNamespace['delete']>().mockResolvedValue() },
    role: 'owner',
    userId: 'u',
    workspaceId: 'w',
  } as unknown as ServiceCtx
  const state = readWikiDraftState.bind(undefined, db, { pageId: 'page', userId: 'u', workspaceId: 'w' })
  return { ctx, sqlite, state }
}
const snapshot = (content: string, expectedDraftRevision: string | null) => ({
  baseRevisionId: 'page-revision',
  content,
  expectedDraftRevision,
  title: 'Draft',
})

describe('durable Wiki draft lifecycle preconditions', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (db) => {
      db.close()
    })
  })

  test('reauthorizes cleanup after publication instead of trusting a reserved page id', async () => {
    const { ctx, sqlite, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A', null)))
    const publication = await runTestEffect(beginWikiDraftPublish(ctx, 'guide', snapshot('A', saved.revision)))
    sqlite.exec(
      "INSERT INTO projects(id,workspace_id,name,key,created_at,updated_at) VALUES ('hidden','w','Hidden','H',1,1); UPDATE wiki_pages SET project_id = 'hidden' WHERE id = 'page'",
    )
    await expect(
      runTestEffect(finishWikiDraftPublish({ ...ctx, role: 'member' }, 'page', publication.revision)),
    ).rejects.toBeInstanceOf(NotFoundError)
    await expect(state()).resolves.toMatchObject({ draft: { content: 'A' }, revision: publication.revision })
  })

  test.each(['page', 'project', 'workspace'] as const)(
    'explicitly cleans heads on %s deletion with FK enforcement off',
    async (parent) => {
      const { ctx, sqlite } = fixture()
      sqlite.exec('PRAGMA foreign_keys = OFF')
      sqlite.exec(
        'CREATE TABLE issues_fts(workspace_id TEXT,issue_id TEXT); CREATE TABLE wiki_fts(workspace_id TEXT,page_id TEXT)',
      )
      const projectId = '00000000-0000-4000-8000-000000000001'
      if (parent === 'project') {
        sqlite
          .prepare('INSERT INTO projects(id,workspace_id,name,key,created_at,updated_at) VALUES (?, ?, ?, ?, 1, 1)')
          .run(projectId, 'w', 'Project', 'P')
        sqlite.prepare('UPDATE wiki_pages SET project_id = ? WHERE id = ?').run(projectId, 'page')
      }
      await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A', null)))
      expect(sqlite.prepare('SELECT count(*) AS count FROM wiki_draft_heads').get()?.count).toBe(1)
      if (parent === 'page') {
        await deleteWikiDraftsForPages(ctx, ['page'])
        sqlite.exec("DELETE FROM wiki_pages WHERE id = 'page'")
      } else if (parent === 'project') {
        await deleteProject(ctx, projectId)
      } else {
        await deleteWorkspace(ctx, 'workspace', 'another-default')
      }
      expect(sqlite.prepare('SELECT count(*) AS count FROM wiki_draft_heads').get()?.count).toBe(0)
      expect(sqlite.prepare('SELECT count(*) AS count FROM wiki_drafts').get()?.count).toBe(0)
    },
  )

  test('preserves existing scratch rows when the new head starts absent', async () => {
    const { sqlite, ctx, state } = fixture()
    sqlite.exec('DROP TABLE wiki_draft_heads')
    sqlite.exec(
      "INSERT INTO wiki_drafts(id,workspace_id,user_id,page_id,title,content,updated_at) VALUES ('legacy','w','u','page','Legacy','Recover me',1)",
    )
    sqlite.exec(await readMigration('0068_wiki_draft_heads.sql'))
    await expect(state()).resolves.toMatchObject({ draft: { content: 'Recover me' }, revision: null })
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('New', null)))
    await expect(state()).resolves.toMatchObject({ draft: { content: 'New' }, revision: saved.revision })
  })

  test('rejects late A after B and rejects stale deletes without changing B', async () => {
    const { ctx, state } = fixture()
    const firstSave = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A', null)))
    const secondSave = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('B', firstSave.revision)))
    const lateSave = saveWikiDraft(ctx, 'guide', snapshot('Late A', firstSave.revision))
    await expect(runTestEffect(lateSave)).rejects.toBeInstanceOf(ConflictError)
    await expect(
      runTestEffect(discardWikiDraft(ctx, 'guide', { expectedDraftRevision: firstSave.revision })),
    ).rejects.toBeInstanceOf(ConflictError)
    await expect(state()).resolves.toMatchObject({ draft: { content: 'B' }, revision: secondSave.revision })
  })

  test('retains a tombstone after discard so old requests cannot resurrect the draft', async () => {
    const { ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A', null)))
    const discarded = await runTestEffect(discardWikiDraft(ctx, 'guide', { expectedDraftRevision: saved.revision }))
    const delayedSave = saveWikiDraft(ctx, 'guide', snapshot('Delayed A', saved.revision))
    await expect(runTestEffect(delayedSave)).rejects.toBeInstanceOf(ConflictError)
    const firstSave = saveWikiDraft(ctx, 'guide', snapshot('Old initial request', null))
    await expect(runTestEffect(firstSave)).rejects.toBeInstanceOf(ConflictError)
    await expect(state()).resolves.toStrictEqual({ draft: null, revision: discarded.revision })
    await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('New intentional edit', discarded.revision)))
    await expect(state()).resolves.toMatchObject({ draft: { content: 'New intentional edit' } })
  })

  test('invalidates old writers before publication and keeps scratch if publishing fails', async () => {
    const { ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('Recoverable A', null)))
    const publication = await runTestEffect(beginWikiDraftPublish(ctx, 'guide', snapshot('A', saved.revision)))
    const lateAutosave = saveWikiDraft(ctx, 'guide', snapshot('Late autosave', saved.revision))
    await expect(runTestEffect(lateAutosave)).rejects.toBeInstanceOf(ConflictError)
    await expect(state()).resolves.toMatchObject({
      draft: { content: 'Recoverable A' },
      revision: publication.revision,
    })
  })

  test('cleans only the reserved publication generation and preserves newer accepted B', async () => {
    const { ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A', null)))
    const publication = await runTestEffect(beginWikiDraftPublish(ctx, 'guide', snapshot('A', saved.revision)))
    const newerSave = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('B', publication.revision)))
    await expect(runTestEffect(finishWikiDraftPublish(ctx, 'page', publication.revision))).resolves.toStrictEqual({
      draftRevision: null,
      ok: true,
    })
    await expect(state()).resolves.toMatchObject({ draft: { content: 'B' }, revision: newerSave.revision })
  })

  test('retains a new head after successful publish cleanup and rejects pre-publication requests', async () => {
    const { ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A', null)))
    const publication = await runTestEffect(beginWikiDraftPublish(ctx, 'guide', snapshot('A', saved.revision)))
    const completed = await runTestEffect(finishWikiDraftPublish(ctx, 'page', publication.revision))
    expect(completed.draftRevision).toStrictEqual(expect.any(String))
    await expect(state()).resolves.toStrictEqual({ draft: null, revision: completed.draftRevision })
    const lateSave = saveWikiDraft(ctx, 'guide', snapshot('Late A', saved.revision))
    await expect(runTestEffect(lateSave)).rejects.toBeInstanceOf(ConflictError)
    const result = await state()
    expect(result.draft).toBeNull()
  })

  test('rolls back head advancement if storing the scratch snapshot fails', async () => {
    const { sqlite, ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A', null)))
    sqlite.exec(
      "CREATE TRIGGER reject_draft_update BEFORE UPDATE ON wiki_drafts BEGIN SELECT RAISE(ABORT, 'storage failed'); END",
    )
    const failedSave = saveWikiDraft(ctx, 'guide', snapshot('B', saved.revision))
    await expect(runTestEffect(failedSave)).rejects.toThrow('storage failed')
    await expect(state()).resolves.toMatchObject({ draft: { content: 'A' }, revision: saved.revision })
  })

  test('advances heads for legacy writes while keeping user scopes independent', async () => {
    const { ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A', null)))
    await runTestEffect(saveWikiDraft({ ...ctx, userId: 'other' }, 'guide', snapshot('Other user', null)))
    await expect(state()).resolves.toMatchObject({ draft: { content: 'A' }, revision: saved.revision })
    await runTestEffect(saveWikiDraft(ctx, 'guide', { content: 'New legacy snapshot', title: 'Legacy client' }))
    const staleSave = saveWikiDraft(ctx, 'guide', snapshot('Stale browser', saved.revision))
    await expect(runTestEffect(staleSave)).rejects.toBeInstanceOf(ConflictError)
    await expect(state()).resolves.toMatchObject({ draft: { content: 'New legacy snapshot' } })
  })
})
