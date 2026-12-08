import { assert, describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { REVIEW_STATUSES } from '#contracts/review-targets.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { configureCore, env } from './fixture-api.ts'
import { authHeaders, seedIssue, seedIssueFixture, seedToken, toolError } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { stringifyOrderedFields, fetchNativeApi, requestOptionsWithBody, nativeMcpRequest } from './native-fetch.ts'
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
  action: unknown,
  options?: { token?: string; issueId?: string; id?: string },
): Promise<Response> {
  return fetchNativeApi(
    `http://localhost/api/files/${options?.id ?? scenario.attachmentId}/review-status`,
    requestOptionsWithBody(
      'PATCH',
      authHeaders(options?.token ?? scenario.fixture.token, scenario.fixture.slug),
      JSON.stringify({ issueId: options?.issueId ?? scenario.fixture.issueId, action }),
    ),
  )
}

const attachmentMetadata = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  reviewStatus: Schema.optionalKey(Schema.String),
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

const expectUnselectedAttachment = async function expectUnselectedAttachment(attachmentId: string): Promise<void> {
  const row = await env.DB.prepare('SELECT review_status FROM attachments WHERE id=?')
    .bind(attachmentId)
    .first<{ review_status: string | null }>()

  expect(row?.review_status).toBeNull()
}

const mcpUpdate = async function mcpUpdate(
  scenario: ReviewTargetFixture,
  action: unknown,
): Promise<JsonRpcResult<{ content: { text: string }[]; isError?: boolean }> | JsonRpcError> {
  const response = await fetchNativeApi(
    `http://localhost/mcp/${scenario.fixture.workspaceId}`,
    nativeMcpRequest(
      'tools/call',
      {
        arguments: { issueId: scenario.fixture.issueId, attachmentId: scenario.attachmentId, action },
        name: 'set_attachment_review_status',
      },
      authHeaders(scenario.fixture.token, scenario.fixture.slug),
    ),
  )

  expect(response.status).toBe(200)

  return response.json()
}

describe('review target MCP tool through the real API and Core Workers', () => {
  test('sets all review statuses and clears selection with canonical metadata readback', async () => {
    expect.hasAssertions()

    const scenario = await seedReviewTarget()
    await runInOrder(REVIEW_STATUSES, async (status): Promise<void> => {
      await resetRateLimits()
      const reply = await mcpUpdate(scenario, { kind: 'set', status })

      expect(reply).not.toHaveProperty('error')

      assert(!('error' in reply), 'Expected a successful JSON-RPC response')

      expect(reply.result.isError).not.toBe(true)
      expect(reply.result.content).toHaveLength(1)
      expect(JSON.parse(reply.result.content[0].text)).toStrictEqual({ ok: true })
      await expect(readMetadata(scenario)).resolves.toMatchObject({ reviewStatus: status })
    })
    await resetRateLimits()
    const cleared = await mcpUpdate(scenario, { kind: 'clear' })
    assert(!('error' in cleared), 'Expected a successful JSON-RPC response')

    expect(cleared.result.isError).not.toBe(true)
    await expect(readMetadata(scenario)).resolves.not.toHaveProperty('reviewStatus')

    await expectUnselectedAttachment(scenario.attachmentId)
  })

  test('returns a safe validation tool error without changing selection', async () => {
    const scenario = await seedReviewTarget()
    const reply = await mcpUpdate(scenario, { kind: 'set', status: 'invalid' })

    expect(toolError(reply)?.code).toBe('validation')

    const metadata = await readMetadata(scenario)

    expect(metadata).not.toHaveProperty('reviewStatus')
  })

  test('denies viewer grants and then revoked visibility without writing', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare("UPDATE group_project_grants SET role='viewer' WHERE project_id=?")
      .bind(scenario.fixture.projectId)
      .run()

    expect(toolError(await mcpUpdate(scenario, { kind: 'clear' }))?.code).toBe('forbidden')

    await env.DB.prepare('DELETE FROM group_project_grants WHERE project_id=?').bind(scenario.fixture.projectId).run()

    expect(toolError(await mcpUpdate(scenario, { kind: 'set', status: 'fixing' }))?.code).toBe('not_found')

    await expectUnselectedAttachment(scenario.attachmentId)
  })
})

describe('review target selection over REST', () => {
  test('selects, updates and removes a review target and exposes canonical attachment metadata', async () => {
    expect.hasAssertions()

    const scenario = await seedReviewTarget()
    const initial = await readMetadata(scenario)

    expect(initial).toMatchObject({ id: scenario.attachmentId, kind: 'url' })
    expect(initial).not.toHaveProperty('reviewStatus')

    await runInOrder(REVIEW_STATUSES, async (status): Promise<void> => {
      await resetRateLimits()
      const response = await update(scenario, { kind: 'set', status })

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toStrictEqual({ ok: true })
      await expect(readMetadata(scenario)).resolves.toMatchObject({
        id: scenario.attachmentId,
        reviewStatus: status,
      })
    })
    await resetRateLimits()
    const cleared = await update(scenario, { kind: 'clear' })

    expect(cleared.status).toBe(200)
    await expect(cleared.json()).resolves.toStrictEqual({ ok: true })
    await expect(readMetadata(scenario)).resolves.not.toHaveProperty('reviewStatus')

    await expectUnselectedAttachment(scenario.attachmentId)
  })

  test.each(['invalid', { kind: 'set' }, { kind: 'clear', status: 'done' }])(
    'rejects malformed review action %j without replacing the current selection',
    async (action) => {
      const scenario = await seedReviewTarget()
      const selected = await update(scenario, { kind: 'set', status: 'fixing' })

      expect(selected.status).toBe(200)

      const result = await update(scenario, action)

      expect(result.status).toBe(400)
      await expect(readMetadata(scenario)).resolves.toMatchObject({ reviewStatus: 'fixing' })
    },
  )

  test('rejects malformed JSON and a legacy status-only request without an action', async () => {
    expect.hasAssertions()

    const scenario = await seedReviewTarget()
    await runInOrder(
      ['{', JSON.stringify({ issueId: scenario.fixture.issueId, status: 'done' })],
      async (body): Promise<void> => {
        const response = await fetchNativeApi(`http://localhost/api/files/${scenario.attachmentId}/review-status`, {
          body,
          headers: authHeaders(scenario.fixture.token, scenario.fixture.slug),
          method: 'PATCH',
        })

        expect(response.status).toBe(400)
      },
    )
    const metadata = await readMetadata(scenario)

    expect(metadata).not.toHaveProperty('reviewStatus')
  })
})

describe('issue and attachment identity over REST', () => {
  test('rejects an attachment belonging to another issue even in the same project', async () => {
    const scenario = await seedReviewTarget()
    const sibling = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId)
    const resolvedValue = await update(scenario, { kind: 'set', status: 'fixing' }, { issueId: sibling.id })

    expect(resolvedValue.status).toBe(404)

    const metadata = await readMetadata(scenario)

    expect(metadata).not.toHaveProperty('reviewStatus')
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
          ['action', { kind: 'set', status: 'fixing' }],
        ]),
      ),
    )

    expect(response.status).toBe(404)

    const metadata = await readMetadata(scenario)

    expect(metadata).not.toHaveProperty('reviewStatus')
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
    const response = await update(
      scenario,
      { kind: 'set', status: 'fixing' },
      { issueId: other.issueId, id: foreignAttachmentId },
    )

    expect(response.status).toBe(404)

    await expectUnselectedAttachment(foreignAttachmentId)
  })
})

describe('review target authorization over REST', () => {
  test('rechecks current project viewer grants and revoked visibility', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare("UPDATE group_project_grants SET role='viewer' WHERE project_id=?")
      .bind(scenario.fixture.projectId)
      .run()
    const response = await update(scenario, { kind: 'set', status: 'fixing' })

    expect(response.status).toBe(403)

    await env.DB.prepare('DELETE FROM group_project_grants WHERE project_id=?').bind(scenario.fixture.projectId).run()
    const apiResponse = await update(scenario, { kind: 'set', status: 'fixing' })

    expect(apiResponse.status).toBe(404)

    await expectUnselectedAttachment(scenario.attachmentId)
  })

  test('rejects read-only credentials without writing', async () => {
    const scenario = await seedReviewTarget()
    const readOnly = await seedToken(scenario.fixture.workspaceId, scenario.fixture.userId, {
      scopes: ['projektor:read'],
    })
    const response = await update(scenario, { kind: 'set', status: 'fixing' }, { token: readOnly })

    expect(response.status).toBe(403)

    const metadata = await readMetadata(scenario)

    expect(metadata).not.toHaveProperty('reviewStatus')
  })

  test('rejects current membership revocation without writing', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id=? AND user_id=?')
      .bind(scenario.fixture.workspaceId, scenario.fixture.userId)
      .run()
    const response = await update(scenario, { kind: 'set', status: 'fixing' })

    expect(response.status).toBe(403)

    await expectUnselectedAttachment(scenario.attachmentId)
  })
})

describe('review target eligibility over REST', () => {
  test('does not select Wiki references for review', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare("UPDATE attachments SET kind='wiki_ref' WHERE id=?").bind(scenario.attachmentId).run()
    const response = await update(scenario, { kind: 'set', status: 'fixing' })

    expect(response.status).toBe(404)

    const metadata = await readMetadata(scenario)

    expect(metadata).not.toHaveProperty('reviewStatus')
  })

  test('does not mutate archived projects', async () => {
    const scenario = await seedReviewTarget()
    await env.DB.prepare('UPDATE projects SET archived_at=2 WHERE id=?').bind(scenario.fixture.projectId).run()
    const response = await update(scenario, { kind: 'set', status: 'fixing' })

    expect(response.status).toBe(404)

    const metadata = await readMetadata(scenario)

    expect(metadata).not.toHaveProperty('reviewStatus')
  })
})
