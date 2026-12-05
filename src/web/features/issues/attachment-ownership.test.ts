import { afterEach, describe, expect, test } from 'vite-plus/test'

import { runInOrder } from '#tests/run-effect.ts'
import { sqliteRowFields } from '#tests/sqlite-records.ts'

import { issueIdentity, project, workspace } from './test/fixtures.ts'
import { fixture, resetFixture } from './test/registered-issue-action.ts'

const { deleteAttachment } = await import('./actions.ts')

describe('issue attachment ownership', () => {
  afterEach(resetFixture)

  test('removes both stored bytes and attachment metadata through the shared storage command', async () => {
    const { invoke, database, r2, invalidated } = fixture()
    database.sqlite.exec(
      "UPDATE attachments SET kind = 'file', r2_key = 'workspace-a/file-a', filename = 'file.txt', content_type = 'text/plain', size = 4, url = NULL WHERE id = 'file-a'",
    )
    await r2.put('workspace-a/file-a', 'data')
    await expect(
      invoke(deleteAttachment, { ...issueIdentity(workspace.slug, 'issue-a'), attachmentId: 'file-a' }),
    ).resolves.toMatchObject({ ok: true, value: { ok: true } })
    await expect(r2.get('workspace-a/file-a')).resolves.toBeNull()
    expect(database.sqlite.prepare("SELECT id FROM attachments WHERE id = 'file-a'").get()).toBeUndefined()
    expect(invalidated).toHaveBeenCalledOnce()
  })

  test("will not delete an attachment absent from the issue's server-loaded attachment set", async () => {
    expect.hasAssertions()
    const { invoke, database } = fixture()
    database.sqlite.exec(`
      INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at) VALUES
        ('foreign-attachment','workspace-a','url','','Other issue','text/uri-list',0,'https://example.test','issue','issue-b','user-a',1),
        ('foreign-workspace','workspace-b','url','','Other workspace','text/uri-list',0,'https://example.test','issue','issue-a','user-a',1),
        ('wiki-attachment','workspace-a','url','','Wiki','text/uri-list',0,'https://example.test','wiki_page','issue-a','user-a',1);
    `)
    await runInOrder(
      ['foreign-attachment', 'foreign-workspace', 'wiki-attachment', 'missing-attachment'],
      async (attachmentId): Promise<void> => {
        await expect(
          invoke(deleteAttachment, {
            workspaceSlug: workspace.slug,
            issueId: 'issue-a',
            attachmentId,
          }),
        ).resolves.toMatchObject({ ok: false, status: 404 })
      },
    )
    expect(sqliteRowFields(database.sqlite.prepare('SELECT COUNT(*) AS count FROM issues').get())).toStrictEqual({
      count: 4,
    })
    expect(
      sqliteRowFields(
        database.sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM attachments WHERE id IN ('foreign-attachment','foreign-workspace','wiki-attachment')",
          )
          .get(),
      ),
    ).toStrictEqual({ count: 3 })
  })

  test('deletes an issue-owned attachment through shared storage command after direct retrieval', async () => {
    const { invoke, database, invalidated } = fixture()
    await expect(
      invoke(deleteAttachment, {
        workspaceSlug: workspace.slug,
        projectId: project.id,
        issueId: 'issue-a',
        attachmentId: 'file-a',
      }),
    ).resolves.toMatchObject({ ok: true, value: { ok: true } })
    expect(database.sqlite.prepare("SELECT id FROM attachments WHERE id = 'file-a'").get()).toBeUndefined()
    expect(invalidated).toHaveBeenCalledOnce()
  })

  test.each([{ issueId: 'hidden-issue' }, { issueId: 'other-issue' }, { issueId: 'issue-b', projectId: project.id }])(
    'rejects attachment deletion under an inaccessible issue: %j',
    async (reference) => {
      const { invoke, database, invalidated } = fixture()
      await expect(
        invoke(deleteAttachment, {
          workspaceSlug: workspace.slug,
          ...reference,
          attachmentId: 'file-a',
        }),
      ).resolves.toMatchObject({ ok: false, status: 404 })
      expect(
        sqliteRowFields(database.sqlite.prepare("SELECT entity_id FROM attachments WHERE id = 'file-a'").get()),
      ).toStrictEqual({
        entity_id: 'issue-a',
      })
      expect(invalidated).toHaveBeenCalledOnce()
    },
  )
})
