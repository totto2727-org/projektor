import { beforeEach, describe, expect, test } from 'vite-plus/test'

import { SQL_NULL } from '#db/sql-null.ts'
import { JSON_NULL } from '#tests/json-null.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { configureCore, env } from './fixture-api.ts'
import { authHeaders, seedIssue, seedIssueFixture, seedToken, toolError } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'

describe('attachment review targets through the real API and Core Workers', () => {
  let fixture: Awaited<ReturnType<typeof seedIssueFixture>>
  let attachmentId: string

  beforeEach(async () => {
    await configureCore({ RATE_LIMIT_API_MAX: '100', RATE_LIMIT_AUTH_MAX: '100' })
    fixture = await seedIssueFixture()
    attachmentId = crypto.randomUUID()
    await env.DB.prepare(`INSERT INTO attachments
    (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at)
    VALUES (?,?,'url','','Design','',0,'https://example.test','issue',?,?,1)`)
      .bind(attachmentId, fixture.workspaceId, fixture.issueId, fixture.userId)
      .run()
  })

  const update = function update(
    status: unknown,
    options: { token?: string; issueId?: string; id?: string } = {},
  ): Promise<Response> {
    return fetchNativeApi(
      `http://localhost/api/files/${options.id ?? attachmentId}/review-status`,
      requestOptionsWithBody(
        'PATCH',
        authHeaders(options.token ?? fixture.token, fixture.slug),
        JSON.stringify({ issueId: options.issueId ?? fixture.issueId, status }),
      ),
    )
  }

  const readMetadata = async function readMetadata(): Promise<unknown> {
    const response = await fetchNativeApi(`http://localhost/api/files/${attachmentId}/metadata`, {
      headers: authHeaders(fixture.token, fixture.slug),
    })
    expect(response.status).toBe(200)
    return response.json()
  }

  const mcpUpdate = async function mcpUpdate(
    status: unknown,
  ): Promise<JsonRpcResult<{ content: { text: string }[]; isError?: boolean }> | JsonRpcError> {
    const response = await fetchNativeApi(
      `http://localhost/mcp/${fixture.workspaceId}`,
      requestOptionsWithBody(
        'POST',
        authHeaders(fixture.token, fixture.slug),
        JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: {
            arguments: { issueId: fixture.issueId, attachmentId, status },
            name: 'set_attachment_review_status',
          },
        }),
      ),
    )
    expect(response.status).toBe(200)
    return response.json()
  }

  describe('review target MCP tool through the real API and Core Workers', () => {
    test('sets all review statuses and clears selection with canonical metadata readback', async () => {
      expect.hasAssertions()
      await runInOrder(
        ['fixing', 'in_review', 'changes_requested', 'done', JSON_NULL],
        async (status): Promise<void> => {
          await resetRateLimits()
          const reply = await mcpUpdate(status)
          expect(reply).not.toHaveProperty('error')
          if ('error' in reply) {
            throw new Error(reply.error.message)
          }
          expect(reply.result.isError).not.toBe(true)
          expect(reply.result.content).toHaveLength(1)
          expect(JSON.parse(reply.result.content[0].text)).toStrictEqual({ ok: true })
          await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: status })
        },
      )
    })

    test('returns a safe validation tool error without changing selection', async () => {
      const reply = await mcpUpdate('invalid')
      expect(toolError(reply)?.code).toBe('validation')
      await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: JSON_NULL })
    })

    test('denies viewer grants and then revoked visibility without writing', async () => {
      await env.DB.prepare("UPDATE group_project_grants SET role='viewer' WHERE project_id=?")
        .bind(fixture.projectId)
        .run()
      expect(toolError(await mcpUpdate('fixing'))?.code).toBe('forbidden')
      await env.DB.prepare('DELETE FROM group_project_grants WHERE project_id=?').bind(fixture.projectId).run()
      expect(toolError(await mcpUpdate('fixing'))?.code).toBe('not_found')
      await expect(
        env.DB.prepare('SELECT review_status FROM attachments WHERE id=?').bind(attachmentId).first(),
      ).resolves.toStrictEqual({ review_status: SQL_NULL })
    })
  })

  describe('review target selection over REST', () => {
    test('selects, updates and removes a review target and exposes canonical attachment metadata', async () => {
      expect.hasAssertions()
      await expect(readMetadata()).resolves.toMatchObject({ id: attachmentId, kind: 'url', reviewStatus: JSON_NULL })
      await runInOrder(
        ['fixing', 'in_review', 'changes_requested', 'done', JSON_NULL],
        async (status): Promise<void> => {
          await resetRateLimits()
          const response = await update(status)
          expect(response.status).toBe(200)
          await expect(response.json()).resolves.toStrictEqual({ ok: true })
          await expect(readMetadata()).resolves.toMatchObject({ id: attachmentId, reviewStatus: status })
        },
      )
    })

    test.each(['invalid', '', 1, {}])('rejects malformed review status %j without a write', async (status) => {
      const result = await update(status)
      expect(result.status).toBe(400)
      await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: JSON_NULL })
    })

    test('rejects malformed JSON and missing status', async () => {
      expect.hasAssertions()
      await runInOrder(['{', JSON.stringify({ issueId: fixture.issueId })], async (body): Promise<void> => {
        const response = await fetchNativeApi(`http://localhost/api/files/${attachmentId}/review-status`, {
          body,
          headers: authHeaders(fixture.token, fixture.slug),
          method: 'PATCH',
        })
        expect(response.status).toBe(400)
      })
      await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: JSON_NULL })
    })
  })

  describe('issue and attachment identity over REST', () => {
    test('rejects an attachment belonging to another issue even in the same project', async () => {
      const sibling = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId)
      const resolvedValue = await update('fixing', { issueId: sibling.id })
      expect(resolvedValue.status).toBe(404)
      await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: JSON_NULL })
    })

    test('treats the path attachment id as authoritative instead of a body override', async () => {
      const response = await fetchNativeApi(
        'http://localhost/api/files/missing-review-target/review-status',
        requestOptionsWithBody(
          'PATCH',
          authHeaders(fixture.token, fixture.slug),
          stringifyOrderedFields([
            ['issueId', fixture.issueId],
            ['attachmentId', attachmentId],
            ['status', 'fixing'],
          ]),
        ),
      )
      expect(response.status).toBe(404)
      await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: JSON_NULL })
    })

    test('confines workspace-bound credentials despite a foreign issue and attachment pair', async () => {
      const other = await seedIssueFixture()
      const foreignAttachmentId = crypto.randomUUID()
      await env.DB.prepare(`INSERT INTO attachments
      (id,workspace_id,kind,r2_key,filename,content_type,size,entity_type,entity_id,created_by_id,created_at)
      VALUES (?,?,'file','other/key','Other','text/plain',1,'issue',?,?,1)`)
        .bind(foreignAttachmentId, other.workspaceId, other.issueId, other.userId)
        .run()
      const response = await update('fixing', { issueId: other.issueId, id: foreignAttachmentId })
      expect(response.status).toBe(404)
      await expect(
        env.DB.prepare('SELECT review_status FROM attachments WHERE id=?').bind(foreignAttachmentId).first(),
      ).resolves.toStrictEqual({ review_status: SQL_NULL })
    })
  })

  describe('review target authorization over REST', () => {
    test('rechecks current project viewer grants and revoked visibility', async () => {
      await env.DB.prepare("UPDATE group_project_grants SET role='viewer' WHERE project_id=?")
        .bind(fixture.projectId)
        .run()
      const response = await update('fixing')
      expect(response.status).toBe(403)
      await env.DB.prepare('DELETE FROM group_project_grants WHERE project_id=?').bind(fixture.projectId).run()
      const apiResponse = await update('fixing')
      expect(apiResponse.status).toBe(404)
      await expect(
        env.DB.prepare('SELECT review_status FROM attachments WHERE id=?').bind(attachmentId).first(),
      ).resolves.toStrictEqual({ review_status: SQL_NULL })
    })

    test('rejects read-only credentials without writing', async () => {
      const readOnly = await seedToken(fixture.workspaceId, fixture.userId, { scopes: ['projektor:read'] })
      const response = await update('fixing', { token: readOnly })
      expect(response.status).toBe(403)
      await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: JSON_NULL })
    })

    test('rejects current membership revocation without writing', async () => {
      await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id=? AND user_id=?')
        .bind(fixture.workspaceId, fixture.userId)
        .run()
      const response = await update('fixing')
      expect(response.status).toBe(403)
      await expect(
        env.DB.prepare('SELECT review_status FROM attachments WHERE id=?').bind(attachmentId).first(),
      ).resolves.toStrictEqual({ review_status: SQL_NULL })
    })
  })

  describe('review target eligibility over REST', () => {
    test('does not select Wiki references for review', async () => {
      await env.DB.prepare("UPDATE attachments SET kind='wiki_ref' WHERE id=?").bind(attachmentId).run()
      const response = await update('fixing')
      expect(response.status).toBe(404)
      await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: JSON_NULL })
    })

    test('does not mutate archived projects', async () => {
      await env.DB.prepare('UPDATE projects SET archived_at=2 WHERE id=?').bind(fixture.projectId).run()
      const response = await update('fixing')
      expect(response.status).toBe(404)
      await expect(readMetadata()).resolves.toMatchObject({ reviewStatus: JSON_NULL })
    })
  })
})
