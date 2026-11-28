import { Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { mintSource, seedFeedbackRow } from './feedback-source-fixture.ts'
import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedGroupGrant,
  seedProject,
  seedProjectFixture,
  seedWorkspaceRoles,
  toolError,
} from './helpers.ts'
import { fetchNativeApi, fetchNativeMcpTool, requestOptionsWithBody } from './native-fetch.ts'
import type { McpToolRequest } from './native-fetch.ts'
import {
  IdResponse,
  JsonListResponse,
  RpcTextResponse,
  TokenResponse,
  parseNativeMcpText,
  readNativeJson,
  readNativeMcpResultText,
} from './response-json.ts'

const callMcpTool = async function callMcpTool(
  workspaceId: string,
  params: McpToolRequest,
  headers: Record<string, string>,
): Promise<typeof RpcTextResponse.Type> {
  const response = await fetchNativeMcpTool(workspaceId, params, headers)
  return readNativeJson(response, RpcTextResponse)
}

const mcpCall = async function mcpCall(
  workspaceId: string,
  params: McpToolRequest,
  headers: Record<string, string>,
): Promise<unknown> {
  const response = await fetchNativeMcpTool(workspaceId, params, headers)
  return response.json()
}

const FeedbackSourceTokenResponse = Schema.Struct({ id: Schema.String, token: Schema.String })
const FeedbackListResponse = Schema.Array(Schema.Struct({ sourceId: Schema.String, status: Schema.String }))

const mcpText = function mcpText<Output extends Schema.Constraint>(
  response: typeof RpcTextResponse.Type,
  schema: Output,
): Output['Type'] {
  const text = readNativeMcpResultText(response.result)
  return parseNativeMcpText(text, schema)
}

describe('feedback source MCP tools — source creation and listings', () => {
  test('create_feedback_source returns a one-time token (owner)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const res = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId, name: 'Onboarding' }, name: 'create_feedback_source' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const out = mcpText(res, FeedbackSourceTokenResponse)
    expect(isNonEmptyText(out.id)).toBe(true)
    expect(isNonEmptyText(out.token)).toBe(true)
  })

  test('create_feedback_source is forbidden for a member (forbidden)', async () => {
    const testFixture = await seedProjectFixture({ role: 'member' })
    const res = await mcpCall(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId, name: 'X' }, name: 'create_feedback_source' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    expect(toolError(res)?.code).toBe('forbidden')
  })

  test('list_feedback_sources never leaks a raw token', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const created = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId, name: 'NPS' }, name: 'create_feedback_source' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const { token } = mcpText(created, FeedbackSourceTokenResponse)

    const listed = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId }, name: 'list_feedback_sources' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    expect(listed.result.content[0].text).not.toContain(token)
  })
})

describe('feedback source MCP tools — source changes and revocation', () => {
  test('update_feedback_source updates fields via MCP (owner)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const created = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId, name: 'Old' }, name: 'create_feedback_source' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const { id } = mcpText(created, IdResponse)

    const res = await callMcpTool(
      testFixture.workspaceId,
      {
        arguments: { description: 'temporary description', isActive: false, name: 'New', sourceId: id },
        name: 'update_feedback_source',
      },
      authHeaders(testFixture.token, testFixture.slug),
    )
    expect(res.result).toBeDefined()

    const cleared = await callMcpTool(
      testFixture.workspaceId,
      // oxlint-disable-next-line unicorn/no-null -- The MCP update explicitly clears the stored description.
      { arguments: { description: null, sourceId: id }, name: 'update_feedback_source' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    expect(cleared.result).toBeDefined()

    const row = await env.DB.prepare('SELECT name, is_active, description FROM feedback_sources WHERE id = ?')
      .bind(id)
      .first<{ name: string; is_active: number; description: string | null }>()
    expect(row?.name).toBe('New')
    expect(row?.is_active).toBe(0)
    expect(row?.description).toBeNull()
  })

  test('revoke_feedback_source stamps revoked_at via MCP (owner)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const created = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId, name: 'S' }, name: 'create_feedback_source' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const { id } = mcpText(created, IdResponse)

    const res = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { sourceId: id }, name: 'revoke_feedback_source' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    expect(res.result).toBeDefined()

    const row = await env.DB.prepare('SELECT revoked_at FROM feedback_sources WHERE id = ?')
      .bind(id)
      .first<{ revoked_at: number | null }>()
    expect(row?.revoked_at).not.toBeNull()
  })
})

describe('feedback source MCP tools — token rotation', () => {
  test('rotate_feedback_source_token invalidates the old token, keeps id + history', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    const created = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId, name: 'R' }, name: 'create_feedback_source' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const { id, token: oldToken } = mcpText(created, FeedbackSourceTokenResponse)
    // Existing feedback under this source
    const fbId = await seedFeedbackRow(id, testFixture, { body: 'keep me' })

    const rotated = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { sourceId: id }, name: 'rotate_feedback_source_token' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const { token: newToken } = mcpText(rotated, TokenResponse)
    expect(newToken).not.toBe(oldToken)

    // Old token now rejected
    const oldRes = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${oldToken}`, 'Content-Type': 'application/json' },
        JSON.stringify({ body: 'x' }),
      ),
    )
    expect(oldRes.status).toBe(401)
    // New token works
    const newRes = await fetchNativeApi(
      'http://localhost/api/feedback/submit',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${newToken}`, 'Content-Type': 'application/json' },
        JSON.stringify({ body: 'y' }),
      ),
    )
    expect(newRes.status).toBe(201)
    // Id + history intact
    const stillThere = await env.DB.prepare('SELECT id FROM feedback WHERE id = ? AND source_id = ?')
      .bind(fbId, id)
      .first<{ id: string }>()
    expect(stillThere?.id).toBe(fbId)
  })
})

describe('feedback read/triage MCP tools — feedback listings', () => {
  test('list_feedback matches REST shape and supports status/sourceId filters', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture, { name: 'Onboarding' })
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(src)
    await seedFeedbackRow(src.id, testFixture, { body: 'new one' })
    await seedFeedbackRow(src.id, testFixture, {
      body: 'reviewed one',
      status: 'reviewed',
    })

    const res = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId }, name: 'list_feedback' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const all = mcpText(res, FeedbackListResponse)
    expect(all).toHaveLength(2)

    const filtered = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId, status: 'reviewed' }, name: 'list_feedback' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const reviewed = mcpText(filtered, FeedbackListResponse)
    expect(reviewed).toHaveLength(1)
    expect(reviewed[0].status).toBe('reviewed')

    const bySource = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { projectId: testFixture.projectId, sourceId: src.id }, name: 'list_feedback' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    expect(mcpText(bySource, JsonListResponse)).toHaveLength(2)
  })

  test('list_feedback is readable by a viewer', async () => {
    const roles = await seedWorkspaceRoles()
    const proj = await seedProject(roles.workspace.id, 'LFV')
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, proj.id, 'viewer')
    const create = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ name: 'S' }),
      ),
    )
    const { id: sourceId } = await readNativeJson(create, IdResponse)
    await seedFeedbackRow(sourceId, { workspaceId: roles.workspace.id, projectId: proj.id })

    const res = await callMcpTool(
      roles.workspace.id,
      { arguments: { projectId: proj.id }, name: 'list_feedback' },
      authHeaders(roles.viewer.token, roles.workspace.slug),
    )
    expect(res.result).toBeDefined()
  })
})

describe('feedback read/triage MCP tools — status updates', () => {
  test('update_feedback_status updates the row without a projectId argument (member+)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(src.id, testFixture)

    const res = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { feedbackId: fbId, status: 'reviewed' }, name: 'update_feedback_status' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    expect(res.result).toBeDefined()

    const row = await env.DB.prepare('SELECT status FROM feedback WHERE id = ?').bind(fbId).first<{ status: string }>()
    expect(row?.status).toBe('reviewed')
  })

  test('update_feedback_status is forbidden for a viewer (forbidden)', async () => {
    const roles = await seedWorkspaceRoles()
    const proj = await seedProject(roles.workspace.id, 'UFV')
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, proj.id, 'viewer')
    const create = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ name: 'S' }),
      ),
    )
    const { id: sourceId } = await readNativeJson(create, IdResponse)
    const fbId = await seedFeedbackRow(sourceId, { workspaceId: roles.workspace.id, projectId: proj.id })

    const res = await mcpCall(
      roles.workspace.id,
      { arguments: { feedbackId: fbId, status: 'reviewed' }, name: 'update_feedback_status' },
      authHeaders(roles.viewer.token, roles.workspace.slug),
    )
    expect(toolError(res)?.code).toBe('forbidden')
  })
})

describe('feedback read/triage MCP tools — issue conversion', () => {
  test('convert_feedback_to_issue creates and links an issue without a projectId argument (member+)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(src.id, testFixture, {
      body: 'The export button is broken',
    })

    const res = await callMcpTool(
      testFixture.workspaceId,
      { arguments: { feedbackId: fbId }, name: 'convert_feedback_to_issue' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const issue = mcpText(res, IdResponse)
    expect(isNonEmptyText(issue.id)).toBe(true)

    const row = await env.DB.prepare('SELECT status, linked_issue_id FROM feedback WHERE id = ?')
      .bind(fbId)
      .first<{ status: string; linked_issue_id: string | null }>()
    expect(row?.status).toBe('actioned')
    expect(row?.linked_issue_id).toBe(issue.id)
  })

  test('convert_feedback_to_issue rejects re-conversion (conflict)', async () => {
    const testFixture = await seedProjectFixture({ role: 'owner' })
    await mintSource(testFixture)
    const src = await env.DB.prepare('SELECT id FROM feedback_sources WHERE project_id = ?')
      .bind(testFixture.projectId)
      .first<{ id: string }>()
    assert.exists(src)
    const fbId = await seedFeedbackRow(src.id, testFixture, { body: 'Repeat me' })

    await mcpCall(
      testFixture.workspaceId,
      { arguments: { feedbackId: fbId }, name: 'convert_feedback_to_issue' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    const second = await mcpCall(
      testFixture.workspaceId,
      { arguments: { feedbackId: fbId }, name: 'convert_feedback_to_issue' },
      authHeaders(testFixture.token, testFixture.slug),
    )
    expect(toolError(second)?.code).toBe('conflict')
  })

  test('convert_feedback_to_issue is forbidden for a viewer (forbidden)', async () => {
    const roles = await seedWorkspaceRoles()
    const proj = await seedProject(roles.workspace.id, 'CFV')
    await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, proj.id, 'viewer')
    const create = await fetchNativeApi(
      `http://localhost/api/projects/${proj.id}/feedback-sources`,
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ name: 'S' }),
      ),
    )
    const { id: sourceId } = await readNativeJson(create, IdResponse)
    const fbId = await seedFeedbackRow(sourceId, { workspaceId: roles.workspace.id, projectId: proj.id }, { body: 'x' })

    const res = await mcpCall(
      roles.workspace.id,
      { arguments: { feedbackId: fbId }, name: 'convert_feedback_to_issue' },
      authHeaders(roles.viewer.token, roles.workspace.slug),
    )
    expect(toolError(res)?.code).toBe('forbidden')
  })
})
