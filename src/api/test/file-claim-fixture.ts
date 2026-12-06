import { expect } from '@effect/vitest'
import { Schema } from 'effect'

import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, hashToken, seedIssueFixture } from './helpers.ts'
import { fetchNativeApi, fetchNativeMcpTool } from './native-fetch.ts'
import type { McpToolRequest } from './native-fetch.ts'
import { MessageBodiesResponse, readNativeJson } from './response-json.ts'

const SINGLE_CLAIM_NOTICE = 1
const HTTP_STATUS_OK = 200
const FRESH_HEARTBEAT_AGE_SECONDS = 0
const STALE_HEARTBEAT_AGE_SECONDS = 200

export interface FileClaimTestContext {
  issueFixture: Awaited<ReturnType<typeof seedIssueFixture>>
}

export const setupClaimFixture = async function setupClaimFixture(context: FileClaimTestContext): Promise<void> {
  context.issueFixture = await seedIssueFixture()
}

type FileClaimRestAuth = Pick<FileClaimTestContext['issueFixture'], 'slug' | 'token'>
export type FileClaimMcpAuth = Pick<FileClaimTestContext['issueFixture'], 'slug' | 'token' | 'workspaceId'>
type FileClaimSessionFixture = Pick<FileClaimTestContext['issueFixture'], 'token' | 'workspaceId'>

export const ClaimPathsResponse = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })).pipe(Schema.mutable),
})

export const claimFiles = async function claimFiles(
  body: Record<string, unknown>,
  { slug, token }: FileClaimRestAuth,
): Promise<Response> {
  return fetchNativeApi('http://localhost/api/file-claims', {
    body: JSON.stringify(body),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

export const releaseFiles = async function releaseFiles(
  body: Record<string, unknown>,
  { slug, token }: FileClaimRestAuth,
): Promise<Response> {
  return fetchNativeApi('http://localhost/api/file-claims/release', {
    body: JSON.stringify(body),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

export const listFileClaims = async function listFileClaims(
  params: Record<string, string> | undefined,
  { slug, token }: FileClaimRestAuth,
): Promise<Response> {
  const qs = new URLSearchParams(params).toString()
  return fetchNativeApi(`http://localhost/api/file-claims${qs ? `?${qs}` : ''}`, {
    headers: authHeaders(token, slug),
  })
}

// Workspace middleware resolves the slug from X-Workspace-Slug.
export const mcpCall = async function mcpCall(
  params: McpToolRequest,
  { slug, token, workspaceId }: FileClaimMcpAuth,
): Promise<Response> {
  const headers = {
    Authorization: `Bearer ${token}`,
    'X-Workspace-Slug': slug,
    'Content-Type': 'application/json',
  }
  return fetchNativeMcpTool(workspaceId, params, headers)
}

export const listMessagesForScope = async function listMessagesForScope(
  scope: string,
  { slug, token }: FileClaimRestAuth,
): Promise<typeof MessageBodiesResponse.Type> {
  const res = await fetchNativeApi(`http://localhost/api/agent-messages?scope=${encodeURIComponent(scope)}`, {
    headers: authHeaders(token, slug),
  })
  expect(res.status).toBe(HTTP_STATUS_OK)
  return readNativeJson(res, MessageBodiesResponse)
}

export const expectClaimNotice = function expectClaimNotice(
  { items }: typeof MessageBodiesResponse.Type,
  fragments: Readonly<string[]>,
): void {
  expect(items).toHaveLength(SINGLE_CLAIM_NOTICE)
  const [{ body }] = items
  expect(fragments.filter((fragment) => !body.includes(fragment))).toStrictEqual([])
}

export const seedSession = async function seedSession(
  { token, workspaceId }: FileClaimSessionFixture,
  opts?: Readonly<{ status?: string; heartbeatAgeSecs?: number; name?: string }>,
): Promise<string> {
  const id = await runTestEffect(fixtureUuid)
  const now = currentEpochSeconds()
  await env.DB.prepare(
    `INSERT INTO agent_sessions
	         (id, workspace_id, issue_id, token_id, name, kind, status, started_at,
	          last_heartbeat_at, ended_at)
	       VALUES (?, ?, NULL, NULL, ?, 'agent', ?, ?, ?, NULL)`,
  )
    .bind(
      id,
      workspaceId,
      opts?.name ?? 'crashed-agent',
      opts?.status ?? 'active',
      now,
      now - (opts?.heartbeatAgeSecs ?? FRESH_HEARTBEAT_AGE_SECONDS),
    )
    .run()
  await env.DB.prepare(`UPDATE agent_sessions SET credential_id =
        (SELECT id FROM api_tokens WHERE token_hash = ?) WHERE id = ?`)
    .bind(await hashToken(token), id)
    .run()
  return id
}

export const claimRow = async function claimRow(
  workspaceId: string,
  path: string,
): Promise<{ released_at: number | null; release_reason: string | null } | null> {
  return env.DB.prepare('SELECT released_at, release_reason FROM issue_file_claims WHERE path = ? AND workspace_id = ?')
    .bind(path, workspaceId)
    .first<{ released_at: number | null; release_reason: string | null }>()
}

export const backdateClaim = async function backdateClaim(
  workspaceId: string,
  path: string,
  secondsAgo: number,
): Promise<void> {
  const claimedAt = currentEpochSeconds() - secondsAgo
  await env.DB.prepare('UPDATE issue_file_claims SET claimed_at = ? WHERE path = ? AND workspace_id = ?')
    .bind(claimedAt, path, workspaceId)
    .run()
}

export const patchStatus = async function patchStatus(
  { slug, token }: FileClaimRestAuth,
  id: string,
  status: string,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/issues/${id}`, {
    body: JSON.stringify({ status }),
    headers: authHeaders(token, slug),
    method: 'PATCH',
  })
}

export const seedStaleAgentSession = async function seedStaleAgentSession({
  token,
  workspaceId,
}: FileClaimSessionFixture): Promise<string> {
  const id = await runTestEffect(fixtureUuid)
  const now = currentEpochSeconds()
  // 200s > the 120s TTL
  await env.DB.prepare(
    `INSERT INTO agent_sessions
				   (id, workspace_id, issue_id, token_id, name, kind, status, started_at, last_heartbeat_at, ended_at)
				 VALUES (?, ?, NULL, NULL, ?, 'agent', 'active', ?, ?, NULL)`,
  )
    .bind(id, workspaceId, 'stale-session-932', now, now - STALE_HEARTBEAT_AGE_SECONDS)
    .run()
  await env.DB.prepare(`UPDATE agent_sessions SET credential_id =
        (SELECT id FROM api_tokens WHERE token_hash = ?) WHERE id = ?`)
    .bind(await hashToken(token), id)
    .run()
  return id
}
