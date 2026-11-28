import { Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { configureCore, env } from './fixture-api.ts'
import { authHeaders, seedIssue, seedIssueFixture, seedToken, toolError } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson } from './response-json.ts'

interface ReviewTargetFixture {
  fixture: Awaited<ReturnType<typeof seedIssueFixture>>
  attachmentId: string
}

const seedReviewTarget = async function seedReviewTarget(): Promise<ReviewTargetFixture> {
  await configureCore({ RATE_LIMIT_API_MAX: '100', RATE_LIMIT_AUTH_MAX: '100' })
  const fixture = await seedIssueFixture()
  const attachmentId = await runTestEffect(fixtureUuid)
  await env.DB.prepare(`INSERT INTO attachments
    (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at)
    VALUES (?,?,'url','','Design','',0,'https://example.test','issue',?,?,1)`)
    .bind(attachmentId, fixture.workspaceId, fixture.issueId, fixture.userId)
    .run()
  return { fixture, attachmentId }
}

const update = async function update(
  scenario: ReviewTargetFixture,
  status: unknown,
  options: { token?: string; issueId?: string; id?: string } = {},
): Promise<Response> {
  return fetchNativeApi(
    `http://localhost/api/files/${options.id ?? scenario.attachmentId}/review-status`,
    requestOptionsWithBody(
      'PATCH',
      authHeaders(options.token ?? scenario.fixture.token, scenario.fixture.slug),
      JSON.stringify({ issueId: options.issueId ?? scenario.fixture.issueId, status }),
    ),
  )
}

const attachmentMetadata = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  reviewStatus: Schema.NullOr(Schema.String),
})
const readMetadata = async function readMetadata(
  scenario: ReviewTargetFixture,
): Promise<typeof attachmentMetadata.Type> {
  const response = await fetchNativeApi(`http://localhost/api/files/${scenario.attachmentId}/metadata`, {
    headers: authHeaders(scenario.fixture.token, scenario.fixture.slug),
  })
  expect(response.status).toBe(200)
  return readNativeJson(response, attachmentMetadata)
}

const mcpUpdate = async function mcpUpdate(
  scenario: ReviewTargetFixture,
  status: unknown,
): Promise<JsonRpcResult<{ content: { text: string }[]; isError?: boolean }> | JsonRpcError> {
  const response = await fetchNativeApi(
    `http://localhost/mcp/${scenario.fixture.workspaceId}`,
    requestOptionsWithBody(
      'POST',
      authHeaders(scenario.fixture.token, scenario.fixture.slug),
      JSON.stringify({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          arguments: { issueId: scenario.fixture.issueId, attachmentId: scenario.attachmentId, status },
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
    const scenario = await seedReviewTarget()
    // oxlint-disable-next-line unicorn/no-null -- The final request clears the selected review status using explicit JSON null.
    await runInOrder(['fixing', 'in_review', 'changes_requested', 'done', null], async (status): Promise<void> => {
      await resetRateLimits()
      const reply = await mcpUpdate(scenario, status)
      expect(reply).not.toHaveProperty('error')
      assert(!('error' in reply), 'Expected a successful JSON-RPC response')
      expect(reply.result.isError).not.toBe(true)
      expect(reply.result.content).toHaveLength(1)
      expect(JSON.parse(reply.result.content[0].text)).toStrictEqual({ ok: true })
      await expect(readMetadata(scenario)).resolves.toMatchObject({ reviewStatus: status })
    })
  })

  test('returns a safe validation tool error without changing selection', async () => {
    const scenario = await seedReviewTarget()
    const reply = await mcpUpdate(scenario, 'invalid')
    expect(toolError(reply)?.code).toBe('validation')
    const metadata = await readMetadata(scenario)
    expect(metadata.reviewStatus).toBeNull()
  })

  test('denies viewer grants and then revoked visibility without writing', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare("UPDATE group_project_grants SET role='viewer' WHERE project_id=?")
      .bind(scenario.fixture.projectId)
      .run()
    expect(toolError(await mcpUpdate(scenario, 'fixing'))?.code).toBe('forbidden')
    await env.DB.prepare('DELETE FROM group_project_grants WHERE project_id=?').bind(scenario.fixture.projectId).run()
    expect(toolError(await mcpUpdate(scenario, 'fixing'))?.code).toBe('not_found')
    await expect(
      env.DB.prepare('SELECT review_status FROM attachments WHERE id=?').bind(scenario.attachmentId).first(),
      // oxlint-disable-next-line unicorn/no-null -- The denied write must leave the selected attachment row present with SQL NULL review_status.
    ).resolves.toStrictEqual({ review_status: null })
  })
})

describe('review target selection over REST', () => {
  test('selects, updates and removes a review target and exposes canonical attachment metadata', async () => {
    expect.hasAssertions()
    const scenario = await seedReviewTarget()
    await expect(readMetadata(scenario)).resolves.toMatchObject({
      id: scenario.attachmentId,
      kind: 'url',
      // oxlint-disable-next-line unicorn/no-null -- Initial attachment metadata must include an explicit JSON null reviewStatus.
      reviewStatus: null,
    })
    // oxlint-disable-next-line unicorn/no-null -- The final request clears the selected review status using explicit JSON null.
    await runInOrder(['fixing', 'in_review', 'changes_requested', 'done', null], async (status): Promise<void> => {
      await resetRateLimits()
      const response = await update(scenario, status)
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toStrictEqual({ ok: true })
      await expect(readMetadata(scenario)).resolves.toMatchObject({
        id: scenario.attachmentId,
        reviewStatus: status,
      })
    })
  })

  test.each(['invalid', '', 1, {}])('rejects malformed review status %j without a write', async (status) => {
    const scenario = await seedReviewTarget()
    const result = await update(scenario, status)
    expect(result.status).toBe(400)
    const metadata = await readMetadata(scenario)
    expect(metadata.reviewStatus).toBeNull()
  })

  test('rejects malformed JSON and missing status', async () => {
    expect.hasAssertions()
    const scenario = await seedReviewTarget()
    await runInOrder(['{', JSON.stringify({ issueId: scenario.fixture.issueId })], async (body): Promise<void> => {
      const response = await fetchNativeApi(`http://localhost/api/files/${scenario.attachmentId}/review-status`, {
        body,
        headers: authHeaders(scenario.fixture.token, scenario.fixture.slug),
        method: 'PATCH',
      })
      expect(response.status).toBe(400)
    })
    const metadata = await readMetadata(scenario)
    expect(metadata.reviewStatus).toBeNull()
  })
})

describe('issue and attachment identity over REST', () => {
  test('rejects an attachment belonging to another issue even in the same project', async () => {
    const scenario = await seedReviewTarget()
    const sibling = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId)
    const resolvedValue = await update(scenario, 'fixing', { issueId: sibling.id })
    expect(resolvedValue.status).toBe(404)
    const metadata = await readMetadata(scenario)
    expect(metadata.reviewStatus).toBeNull()
  })

  test('treats the path attachment id as authoritative instead of a body override', async () => {
    const scenario = await seedReviewTarget()
    const response = await fetchNativeApi(
      'http://localhost/api/files/missing-review-target/review-status',
      requestOptionsWithBody(
        'PATCH',
        authHeaders(scenario.fixture.token, scenario.fixture.slug),
        stringifyOrderedFields([
          ['issueId', scenario.fixture.issueId],
          ['attachmentId', scenario.attachmentId],
          ['status', 'fixing'],
        ]),
      ),
    )
    expect(response.status).toBe(404)
    const metadata = await readMetadata(scenario)
    expect(metadata.reviewStatus).toBeNull()
  })

  test('confines workspace-bound credentials despite a foreign issue and attachment pair', async () => {
    const scenario = await seedReviewTarget()
    const other = await seedIssueFixture()
    const foreignAttachmentId = await runTestEffect(fixtureUuid)
    await env.DB.prepare(`INSERT INTO attachments
    (id,workspace_id,kind,r2_key,filename,content_type,size,entity_type,entity_id,created_by_id,created_at)
    VALUES (?,?,'file','other/key','Other','text/plain',1,'issue',?,?,1)`)
      .bind(foreignAttachmentId, other.workspaceId, other.issueId, other.userId)
      .run()
    const response = await update(scenario, 'fixing', { issueId: other.issueId, id: foreignAttachmentId })
    expect(response.status).toBe(404)
    await expect(
      env.DB.prepare('SELECT review_status FROM attachments WHERE id=?').bind(foreignAttachmentId).first(),
      // oxlint-disable-next-line unicorn/no-null -- The denied write must leave the selected attachment row present with SQL NULL review_status.
    ).resolves.toStrictEqual({ review_status: null })
  })
})

describe('review target authorization over REST', () => {
  test('rechecks current project viewer grants and revoked visibility', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare("UPDATE group_project_grants SET role='viewer' WHERE project_id=?")
      .bind(scenario.fixture.projectId)
      .run()
    const response = await update(scenario, 'fixing')
    expect(response.status).toBe(403)
    await env.DB.prepare('DELETE FROM group_project_grants WHERE project_id=?').bind(scenario.fixture.projectId).run()
    const apiResponse = await update(scenario, 'fixing')
    expect(apiResponse.status).toBe(404)
    await expect(
      env.DB.prepare('SELECT review_status FROM attachments WHERE id=?').bind(scenario.attachmentId).first(),
      // oxlint-disable-next-line unicorn/no-null -- The denied write must leave the selected attachment row present with SQL NULL review_status.
    ).resolves.toStrictEqual({ review_status: null })
  })

  test('rejects read-only credentials without writing', async () => {
    const scenario = await seedReviewTarget()
    const readOnly = await seedToken(scenario.fixture.workspaceId, scenario.fixture.userId, {
      scopes: ['projektor:read'],
    })
    const response = await update(scenario, 'fixing', { token: readOnly })
    expect(response.status).toBe(403)
    const metadata = await readMetadata(scenario)
    expect(metadata.reviewStatus).toBeNull()
  })

  test('rejects current membership revocation without writing', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id=? AND user_id=?')
      .bind(scenario.fixture.workspaceId, scenario.fixture.userId)
      .run()
    const response = await update(scenario, 'fixing')
    expect(response.status).toBe(403)
    await expect(
      env.DB.prepare('SELECT review_status FROM attachments WHERE id=?').bind(scenario.attachmentId).first(),
      // oxlint-disable-next-line unicorn/no-null -- The denied write must leave the selected attachment row present with SQL NULL review_status.
    ).resolves.toStrictEqual({ review_status: null })
  })
})

describe('review target eligibility over REST', () => {
  test('does not select Wiki references for review', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare("UPDATE attachments SET kind='wiki_ref' WHERE id=?").bind(scenario.attachmentId).run()
    const response = await update(scenario, 'fixing')
    expect(response.status).toBe(404)
    const metadata = await readMetadata(scenario)
    expect(metadata.reviewStatus).toBeNull()
  })

  test('does not mutate archived projects', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare('UPDATE projects SET archived_at=2 WHERE id=?').bind(scenario.fixture.projectId).run()
    const response = await update(scenario, 'fixing')
    expect(response.status).toBe(404)
    const metadata = await readMetadata(scenario)
    expect(metadata.reviewStatus).toBeNull()
  })
})
