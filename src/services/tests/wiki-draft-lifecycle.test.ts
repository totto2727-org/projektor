import { Predicate } from 'effect'
import { describe, expect, onTestFinished, test } from 'vite-plus/test'
import type { z } from 'zod'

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
import type { VersionedWikiDraftInputSchema } from '#contracts/inputs/wiki.ts'
import { readMigration } from '#db/test/helpers.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { inMemoryKV, inMemoryR2 } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

const fixture = function fixture(): {
  ctx: ServiceCtx
  sqlite: ReturnType<typeof createTestDatabase>['sqlite']
  state: () => ReturnType<typeof readWikiDraftState>
} {
  const { sqlite, db, close } = createTestDatabase()
  onTestFinished(close)
  sqlite.exec(`
    INSERT INTO workspaces(id,name,slug,created_at) VALUES ('w','Workspace','workspace',1);
    INSERT INTO users(id,email,name,created_at) VALUES ('u','u@test.local','User',1),('other','other@test.local','Other',1);
    INSERT INTO wiki_pages(id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at)
      VALUES ('page','w','guide','Published','Published content','u','u',1,1);
  `)
  // A scratch write and its CAS head advance must roll back together.
  db.batch = async function batch<T>(statements: Parameters<typeof db.batch>[0]): Promise<D1Result<T>[]> {
    sqlite.exec('BEGIN')
    try {
      const results = await Array.fromAsync(statements.values().map(async (statement) => statement.all<T>()))
      sqlite.exec('COMMIT')
      return results
    } catch (error) {
      sqlite.exec('ROLLBACK')
      throw error
    }
  }
  const ctx: ServiceCtx = { db, kv: inMemoryKV(), r2: inMemoryR2(), role: 'owner', userId: 'u', workspaceId: 'w' }
  const state = readWikiDraftState.bind(undefined, db, { pageId: 'page', userId: 'u', workspaceId: 'w' })
  return { ctx, sqlite, state }
}
const snapshot = (
  content: string,
  // oxlint-disable-next-line unicorn/no-null -- A first versioned write sends an explicit null precondition; omission selects legacy writes.
  expectedDraftRevision: string | null = null,
): z.input<typeof VersionedWikiDraftInputSchema> => ({
  baseRevisionId: 'page-revision',
  content,
  expectedDraftRevision,
  title: 'Draft',
})

const deletionFixture = function deletionFixture(
  pageProjectId?: string,
): Pick<ReturnType<typeof fixture>, 'ctx' | 'sqlite'> {
  const { ctx, sqlite } = fixture()
  sqlite.exec('PRAGMA foreign_keys = OFF')
  sqlite.exec(
    'CREATE TABLE issues_fts(workspace_id TEXT,issue_id TEXT); CREATE TABLE wiki_fts(workspace_id TEXT,page_id TEXT)',
  )
  if (Predicate.isNotNullish(pageProjectId)) {
    sqlite
      .prepare('INSERT INTO projects(id,workspace_id,name,key,created_at,updated_at) VALUES (?, ?, ?, ?, 1, 1)')
      .run(pageProjectId, 'w', 'Project', 'P')
    sqlite.prepare('UPDATE wiki_pages SET project_id = ? WHERE id = ?').run(pageProjectId, 'page')
  }
  return { ctx, sqlite }
}

const projectId = '00000000-0000-4000-8000-000000000001'

describe('durable Wiki draft lifecycle preconditions', () => {
  test('reauthorizes cleanup after publication instead of trusting a reserved page id', async () => {
    const { ctx, sqlite, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A')))
    const publication = await runTestEffect(beginWikiDraftPublish(ctx, 'guide', snapshot('A', saved.revision)))
    sqlite.exec(
      "INSERT INTO projects(id,workspace_id,name,key,created_at,updated_at) VALUES ('hidden','w','Hidden','H',1,1); UPDATE wiki_pages SET project_id = 'hidden' WHERE id = 'page'",
    )
    await expect(
      runTestEffect(finishWikiDraftPublish({ ...ctx, role: 'member' }, 'page', publication.revision)),
    ).rejects.toBeInstanceOf(NotFoundError)
    await expect(state()).resolves.toMatchObject({ draft: { content: 'A' }, revision: publication.revision })
  })

  test.each([
    {
      parent: 'page',
      remove: async (ctx: ServiceCtx, sqlite: ReturnType<typeof fixture>['sqlite']) => {
        await deleteWikiDraftsForPages(ctx, ['page'])
        sqlite.exec("DELETE FROM wiki_pages WHERE id = 'page'")
      },
    },
    {
      parent: 'project',
      pageProjectId: projectId,
      remove: async (ctx: ServiceCtx) => {
        await deleteProject(ctx, projectId)
      },
    },
    {
      parent: 'workspace',
      remove: async (ctx: ServiceCtx) => {
        await deleteWorkspace(ctx, 'workspace', 'another-default')
      },
    },
  ])('explicitly cleans heads on $parent deletion with FK enforcement off', async ({ remove, pageProjectId }) => {
    const { ctx, sqlite } = deletionFixture(pageProjectId)
    await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A')))
    expect(sqlite.prepare('SELECT count(*) AS count FROM wiki_draft_heads').get()?.count).toBe(1)
    await remove(ctx, sqlite)
    expect(sqlite.prepare('SELECT count(*) AS count FROM wiki_draft_heads').get()?.count).toBe(0)
    expect(sqlite.prepare('SELECT count(*) AS count FROM wiki_drafts').get()?.count).toBe(0)
  })

  test('preserves existing scratch rows when the new head starts absent', async () => {
    const { sqlite, ctx, state } = fixture()
    sqlite.exec('DROP TABLE wiki_draft_heads')
    sqlite.exec(
      "INSERT INTO wiki_drafts(id,workspace_id,user_id,page_id,title,content,updated_at) VALUES ('legacy','w','u','page','Legacy','Recover me',1)",
    )
    sqlite.exec(await readMigration('0068_wiki_draft_heads.sql'))
    const legacy = await state()
    expect(legacy.revision).toBeNull()
    expect(legacy.draft?.content).toBe('Recover me')
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('New')))
    await expect(state()).resolves.toMatchObject({ draft: { content: 'New' }, revision: saved.revision })
  })
})

describe('draft revision preconditions', () => {
  test('rejects late A after B and rejects stale deletes without changing B', async () => {
    const { ctx, state } = fixture()
    const firstSave = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A')))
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
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A')))
    const discarded = await runTestEffect(discardWikiDraft(ctx, 'guide', { expectedDraftRevision: saved.revision }))
    const delayedSave = saveWikiDraft(ctx, 'guide', snapshot('Delayed A', saved.revision))
    await expect(runTestEffect(delayedSave)).rejects.toBeInstanceOf(ConflictError)
    const firstSave = saveWikiDraft(ctx, 'guide', snapshot('Old initial request'))
    await expect(runTestEffect(firstSave)).rejects.toBeInstanceOf(ConflictError)
    // oxlint-disable-next-line unicorn/no-null -- A tombstone retains its revision with an explicitly null scratch draft.
    await expect(state()).resolves.toStrictEqual({ draft: null, revision: discarded.revision })
    await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('New intentional edit', discarded.revision)))
    await expect(state()).resolves.toMatchObject({ draft: { content: 'New intentional edit' } })
  })

  test('invalidates old writers before publication and keeps scratch if publishing fails', async () => {
    const { ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('Recoverable A')))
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
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A')))
    const publication = await runTestEffect(beginWikiDraftPublish(ctx, 'guide', snapshot('A', saved.revision)))
    const newerSave = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('B', publication.revision)))
    await expect(runTestEffect(finishWikiDraftPublish(ctx, 'page', publication.revision))).resolves.toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- Cleanup reports null when the publication no longer owns the current revision.
      draftRevision: null,
      ok: true,
    })
    await expect(state()).resolves.toMatchObject({ draft: { content: 'B' }, revision: newerSave.revision })
  })

  test('retains a new head after successful publish cleanup and rejects pre-publication requests', async () => {
    const { ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A')))
    const publication = await runTestEffect(beginWikiDraftPublish(ctx, 'guide', snapshot('A', saved.revision)))
    const completed = await runTestEffect(finishWikiDraftPublish(ctx, 'page', publication.revision))
    expect(completed.draftRevision).toStrictEqual(expect.any(String))
    // oxlint-disable-next-line unicorn/no-null -- A tombstone retains its revision with an explicitly null scratch draft.
    await expect(state()).resolves.toStrictEqual({ draft: null, revision: completed.draftRevision })
    const lateSave = saveWikiDraft(ctx, 'guide', snapshot('Late A', saved.revision))
    await expect(runTestEffect(lateSave)).rejects.toBeInstanceOf(ConflictError)
    const result = await state()
    expect(result.draft).toBeNull()
  })

  test('rolls back head advancement if storing the scratch snapshot fails', async () => {
    const { sqlite, ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A')))
    sqlite.exec(
      "CREATE TRIGGER reject_draft_update BEFORE UPDATE ON wiki_drafts BEGIN SELECT RAISE(ABORT, 'storage failed'); END",
    )
    const failedSave = saveWikiDraft(ctx, 'guide', snapshot('B', saved.revision))
    await expect(runTestEffect(failedSave)).rejects.toThrow('storage failed')
    await expect(state()).resolves.toMatchObject({ draft: { content: 'A' }, revision: saved.revision })
  })

  test('advances heads for legacy writes while keeping user scopes independent', async () => {
    const { ctx, state } = fixture()
    const saved = await runTestEffect(saveWikiDraft(ctx, 'guide', snapshot('A')))
    await runTestEffect(saveWikiDraft({ ...ctx, userId: 'other' }, 'guide', snapshot('Other user')))
    await expect(state()).resolves.toMatchObject({ draft: { content: 'A' }, revision: saved.revision })
    await runTestEffect(saveWikiDraft(ctx, 'guide', { content: 'New legacy snapshot', title: 'Legacy client' }))
    const staleSave = saveWikiDraft(ctx, 'guide', snapshot('Stale browser', saved.revision))
    await expect(runTestEffect(staleSave)).rejects.toBeInstanceOf(ConflictError)
    await expect(state()).resolves.toMatchObject({ draft: { content: 'New legacy snapshot' } })
  })
})
