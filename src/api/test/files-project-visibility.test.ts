import { describe, test, expect, assert } from '@effect/vitest'
import { String } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import { mcpCall } from './files-test-fixture.ts'
import { env } from './fixture-api.ts'
import {
  seedFixture,
  seedUser,
  seedMember,
  seedToken,
  seedProject,
  seedGroupGrant,
  seedIssue,
  authHeaders,
  toolError,
} from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

type AttachmentVisibilityFixture = Readonly<{
  adminToken: string
  grantedProjectId: string
  hiddenAttachmentId: string
  hiddenIssueId: string
  hiddenR2Key: string
  memberId: string
  memberToken: string
  slug: string
  workspaceId: string
}>

const seedAttachment = async function seedAttachment(
  { workspaceId, memberId }: Pick<AttachmentVisibilityFixture, 'memberId' | 'workspaceId'>,
  { entityType, entityId, filename }: Readonly<{ entityType: string; entityId: string; filename: string }>,
): Promise<{ id: string; r2Key: string }> {
  const id = await runTestEffect(fixtureUuid)
  const r2Key = `${workspaceId}/${await runTestEffect(fixtureUuid)}`
  await env.R2.put(r2Key, 'secret bytes')
  await env.DB.prepare(
    `INSERT INTO attachments (id, workspace_id, kind, r2_key, filename, content_type, size,
	       entity_type, entity_id, created_by_id, created_at)
	     VALUES (?, ?, 'file', ?, ?, 'text/plain', 12, ?, ?, ?, ?)`,
  )
    .bind(id, workspaceId, r2Key, filename, entityType, entityId, memberId, currentEpochSeconds())
    .run()
  return { id, r2Key }
}

const seedAttachmentVisibilityFixture =
  async function seedAttachmentVisibilityFixture(): Promise<AttachmentVisibilityFixture> {
    const { workspace, token: memberToken, user } = await seedFixture()
    const { slug, id: workspaceId } = workspace
    const memberId = user.id

    const admin = await seedUser(`admin-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
    await seedMember(workspaceId, admin.id, 'admin')
    const adminToken = await seedToken(workspaceId, admin.id)

    const granted = await seedProject(workspaceId, 'OPEN')
    await seedGroupGrant(workspaceId, memberId, granted.id, 'member')

    const hidden = await seedProject(workspaceId, 'SECRET')
    const issue = await seedIssue(workspaceId, hidden.id, admin.id, { title: 'Hidden issue' })
    const attachment = await seedAttachment(
      { memberId, workspaceId },
      { entityId: issue.id, entityType: 'issue', filename: 'confidential.txt' },
    )
    return {
      adminToken,
      grantedProjectId: granted.id,
      hiddenAttachmentId: attachment.id,
      hiddenIssueId: issue.id,
      hiddenR2Key: attachment.r2Key,
      memberId,
      memberToken,
      slug,
      workspaceId,
    }
  }

const asMember = ({
  memberToken,
  slug,
}: Pick<AttachmentVisibilityFixture, 'memberToken' | 'slug'>): {
  Authorization: string
  'X-Workspace-Slug': string
  'Content-Type': string
} => authHeaders(memberToken, slug)

const scenarios: [title: string, run: () => Promise<void>][] = [
  // A project the member holds no grant on, with an issue and an attachment on it.
  // A project the member can write.

  [
    'hides attachments on an issue in a project the member has no grant on',
    async (): Promise<void> => {
      const visibilityFixture = await seedAttachmentVisibilityFixture()
      const { hiddenIssueId } = visibilityFixture
      const res = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${hiddenIssueId}`, {
        headers: asMember(visibilityFixture),
      })

      expect(res.status).toBe(200)
      /*
       * The filename alone is the leak this closes — "acquisition-terms.pdf" on a ticket
       * you cannot see tells you plenty without the bytes.
       */
      await expect(res.json()).resolves.toStrictEqual([])
    },
  ],

  [
    '404s the metadata read for an attachment on an invisible issue',
    async (): Promise<void> => {
      const visibilityFixture = await seedAttachmentVisibilityFixture()
      const { hiddenAttachmentId } = visibilityFixture
      const res = await fetchNativeApi(`http://localhost/api/files/${hiddenAttachmentId}/metadata`, {
        headers: asMember(visibilityFixture),
      })

      expect(res.status).toBe(404)
    },
  ],

  [
    '404s the download rather than streaming the bytes',
    async (): Promise<void> => {
      const visibilityFixture = await seedAttachmentVisibilityFixture()
      const { hiddenAttachmentId } = visibilityFixture
      const res = await fetchNativeApi(`http://localhost/api/files/${hiddenAttachmentId}`, {
        headers: asMember(visibilityFixture),
      })

      expect(res.status).toBe(404)
      /*
       * Assert on the body too: the route 404s separately when the R2 object is missing,
       * so a status check alone would pass even if authz were bypassed and the object
       * simply absent. This proves the row was never handed over.
       */
      await expect(res.text()).resolves.not.toContain('secret bytes')
    },
  ],

  [
    '404s the delete and leaves the R2 object intact',
    async (): Promise<void> => {
      const visibilityFixture = await seedAttachmentVisibilityFixture()
      const { hiddenAttachmentId, hiddenR2Key } = visibilityFixture
      const res = await fetchNativeApi(`http://localhost/api/files/${hiddenAttachmentId}`, {
        headers: asMember(visibilityFixture),
        method: 'DELETE',
      })

      expect(res.status).toBe(404)
      await expect(env.R2.get(hiddenR2Key)).resolves.not.toBeNull()

      const row = await env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(hiddenAttachmentId).first()

      expect(row).not.toBeNull()
    },
  ],

  [
    'hides attachments on a wiki page in an invisible project, but not workspace-level ones',
    async (): Promise<void> => {
      const visibilityFixture = await seedAttachmentVisibilityFixture()
      const { memberId, workspaceId } = visibilityFixture
      const now = currentEpochSeconds()
      const hiddenProject = await env.DB.prepare("SELECT id FROM projects WHERE workspace_id = ? AND key = 'SECRET'")
        .bind(workspaceId)
        .first<{ id: string }>()

      assert.exists(hiddenProject)
      const projectsByScope: Record<string, string | null> = {
        scoped: hiddenProject.id,
        // oxlint-disable-next-line unicorn/no-null -- The workspace-wide wiki page stores SQL NULL in project_id.
        global: null,
      }
      const pages: Record<string, string> = {
        scoped: await runTestEffect(fixtureUuid),
        global: await runTestEffect(fixtureUuid),
      }
      await runInOrder(Object.entries(pages), async ([name, id]): Promise<void> => {
        await env.DB.prepare(
          `INSERT INTO wiki_pages (id, workspace_id, project_id, slug, title, content,
		       parent_id, created_by_id, updated_by_id, created_at, updated_at)
		     VALUES (?, ?, ?, ?, ?, '', NULL, ?, ?, ?, ?)`,
        )
          .bind(
            id,
            workspaceId,
            projectsByScope[name],
            `page-${name}-${id.slice(0, 8)}`,
            name,
            memberId,
            memberId,
            now,
            now,
          )
          .run()
        await seedAttachment(visibilityFixture, { entityId: id, entityType: 'wiki_page', filename: `${name}.txt` })
      })

      const scoped = await fetchNativeApi(`http://localhost/api/files?entityType=wiki_page&entityId=${pages.scoped}`, {
        headers: asMember(visibilityFixture),
      })

      await expect(scoped.json()).resolves.toStrictEqual([])

      /*
       * A null project_id is a workspace-level page. Filtering these out too would be a
       * silent regression that the invisible-project assertions above cannot catch.
       */
      const global = await fetchNativeApi(`http://localhost/api/files?entityType=wiki_page&entityId=${pages.global}`, {
        headers: asMember(visibilityFixture),
      })
      const visibleAttachments = await readNativeJson(global, ApiResults.apiListAttachments)

      expect(visibleAttachments).toHaveLength(1)
    },
  ],

  [
    'still shows the attachment to a workspace admin',
    async (): Promise<void> => {
      const { adminToken, hiddenAttachmentId, hiddenIssueId, slug } = await seedAttachmentVisibilityFixture()
      /*
       * The filter must be scoped to grant-less members; an admin losing access would be
       * this fix overshooting into a denial of service.
       */
      const list = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${hiddenIssueId}`, {
        headers: authHeaders(adminToken, slug),
      })
      const attachments = await readNativeJson(list, ApiResults.apiListAttachments)

      expect(attachments).toHaveLength(1)

      const meta = await fetchNativeApi(`http://localhost/api/files/${hiddenAttachmentId}/metadata`, {
        headers: authHeaders(adminToken, slug),
      })

      expect(meta.status).toBe(200)
    },
  ],

  [
    'still lists an attachment whose entity_id resolves to nothing',
    async (): Promise<void> => {
      const visibilityFixture = await seedAttachmentVisibilityFixture()
      /* The entity_id column is not a foreign key, so free-floating attachments are legal and have no
       * project to authorise against. Requiring a *visible* owner rather than the absence
       * of an invisible one would make these vanish from their own uploader's view. */
      const orphanId = await runTestEffect(fixtureUuid)
      await seedAttachment(visibilityFixture, { entityId: orphanId, entityType: 'issue', filename: 'orphan.txt' })

      const res = await fetchNativeApi(`http://localhost/api/files?entityType=issue&entityId=${orphanId}`, {
        headers: asMember(visibilityFixture),
      })
      const attachments = await readNativeJson(res, ApiResults.apiListAttachments)

      expect(attachments.map((attachment) => attachment.filename)).toStrictEqual(['orphan.txt'])
    },
  ],

  [
    'rejects uploading onto an issue in an invisible project without orphaning the R2 object',
    async (): Promise<void> => {
      const { hiddenIssueId, hiddenR2Key, memberToken, slug, workspaceId } = await seedAttachmentVisibilityFixture()
      const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM attachments WHERE workspace_id = ?')
        .bind(workspaceId)
        .first<{ n: number }>()

      const form = new FormData()
      form.append('file', new File(['planted'], 'planted.txt', { type: 'text/plain' }))
      form.append('entityType', 'issue')
      form.append('entityId', hiddenIssueId)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${memberToken}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      /*
       * 404, not 403: an invisible project 404s so its existence never leaks (see
       * requireProjectAccess).
       */
      expect(res.status).toBe(404)

      const after = await env.DB.prepare('SELECT COUNT(*) AS n FROM attachments WHERE workspace_id = ?')
        .bind(workspaceId)
        .first<{ n: number }>()

      expect(after?.n).toBe(before?.n)

      /*
       * The route puts bytes in R2 before recordUpload can reject, so it must clean up or
       * every rejected upload leaves a billable orphan.
       */
      const keys = await env.R2.list({ prefix: `${workspaceId}/` })

      expect(keys.objects.map((object) => object.key)).toStrictEqual([hiddenR2Key])
    },
  ],

  [
    'rejects a link attachment onto an issue in an invisible project',
    async (): Promise<void> => {
      const visibilityFixture = await seedAttachmentVisibilityFixture()
      const { hiddenIssueId } = visibilityFixture
      const res = await fetchNativeApi(
        'http://localhost/api/files/links',
        requestOptionsWithBody(
          'POST',
          asMember(visibilityFixture),
          JSON.stringify({ kind: 'url', entityType: 'issue', entityId: hiddenIssueId, url: 'https://example.com' }),
        ),
      )

      expect(res.status).toBe(404)
    },
  ],

  [
    "rejects an upload onto a project where the member's grant is viewer-only",
    async (): Promise<void> => {
      const { grantedProjectId, memberId, slug, workspaceId } = await seedAttachmentVisibilityFixture()
      const viewerUser = await seedUser(`viewer-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
      await seedMember(workspaceId, viewerUser.id, 'member')
      await seedGroupGrant(workspaceId, viewerUser.id, grantedProjectId, 'viewer')
      const viewerToken = await seedToken(workspaceId, viewerUser.id)
      const issue = await seedIssue(workspaceId, grantedProjectId, memberId, { title: 'Open issue' })

      const form = new FormData()
      form.append('file', new File(['nope'], 'nope.txt', { type: 'text/plain' }))
      form.append('entityType', 'issue')
      form.append('entityId', issue.id)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${viewerToken}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      /*
       * 403, not 404: the project is visible to them, the write is what's refused. Their
       * workspace role is `member`, so the flat requireAttachmentWrite guard passes and only
       * the per-project grant can reject this.
       */
      expect(res.status).toBe(403)
    },
  ],

  [
    'still allows an upload onto an issue in a project the member can write',
    async (): Promise<void> => {
      const { grantedProjectId, memberId, memberToken, slug, workspaceId } = await seedAttachmentVisibilityFixture()
      const issue = await seedIssue(workspaceId, grantedProjectId, memberId, { title: 'Open issue' })
      const form = new FormData()
      form.append('file', new File(['fine'], 'fine.txt', { type: 'text/plain' }))
      form.append('entityType', 'issue')
      form.append('entityId', issue.id)
      const res = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${memberToken}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      expect(res.status).toBe(201)
    },
  ],

  [
    'hides the attachment from the MCP surface too',
    async (): Promise<void> => {
      const visibilityFixture = await seedAttachmentVisibilityFixture()
      const { hiddenAttachmentId, workspaceId } = visibilityFixture
      const res = await mcpCall(
        workspaceId,
        { name: 'get_attachment', arguments: { id: hiddenAttachmentId } },
        asMember(visibilityFixture),
      )

      expect('error' in res).toBe(false)
      expect(toolError(res)?.code).toBe('not_found')
    },
  ],
]

describe('attachment project visibility', () => {
  test.for(scenarios)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
