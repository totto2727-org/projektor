import { BrowserCrypto } from '@effect/platform-browser'
import { Crypto, Effect } from 'effect'
import { Hono } from 'hono'
import { assert, afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { authMiddleware } from '#api/middleware/auth.ts'
/*
 * PROJ-889: MCP calls get the full ServiceCtx (realtime hub, waitUntil) and every auth
 * strategy records its method + credential on the request context.
 */
import { ApiAuthInfo } from '#contracts/api-auth.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import type { HonoEnv } from '#types'

import { env, getCoreObservations, resetCoreObservations } from './fixture-api.ts'
import { hashToken, seedFixture, seedIssueFixture, seedUserToken } from './helpers.ts'
import { fetchNativeMcpTool } from './native-fetch.ts'
import { McpRpcResponse, readNativeJson } from './response-json.ts'

const fixtureUuid = Crypto.Crypto.use((service) => service.randomUUIDv4()).pipe(Effect.provide(BrowserCrypto.layer))

describe('covers PROJ-889: MCP mutations broadcast like REST', () => {
  test('add_comment over MCP posts a realtime event to the workspace hub', async () => {
    const testFixture = await seedIssueFixture()
    await resetCoreObservations()

    const res = await fetchNativeMcpTool(
      testFixture.workspaceId,
      { arguments: { issueId: testFixture.issueId, body: 'hi' }, name: 'add_comment' },
      { Authorization: `Bearer ${testFixture.token}`, 'Content-Type': 'application/json' },
    )
    expect(res.status).toBe(200)
    const rpc = await readNativeJson(res, McpRpcResponse)
    expect(rpc.error).toBeUndefined()
    assert.isDefined(rpc.result)
    expect(rpc.result.isError).not.toBe(true)

    await expect
      .poll(async () => {
        const observations = await getCoreObservations()
        return observations.broadcasts.length
      })
      .toBeGreaterThan(0)
    const { broadcasts } = await getCoreObservations()
    const [broadcast] = broadcasts
    assert.isDefined(broadcast, 'expected a recorded workspace broadcast')
    expect(broadcast.url).toMatch(/\/broadcast$/u)
    expect(JSON.parse(broadcast.body)).toMatchObject({
      workspaceId: testFixture.workspaceId,
      projectId: testFixture.projectId,
      type: 'comment.created',
      data: { issueId: testFixture.issueId },
    })
  })
})

const whoami = async function whoami(headers: Record<string, string> = {}): Promise<typeof ApiAuthInfo.Type> {
  const app = new Hono<HonoEnv>()
  app.use('*', authMiddleware)
  app.get('/whoami', (httpContext) => httpContext.json(httpContext.get('auth')))
  const res = await app.request('/whoami', { headers }, env, {
    waitUntil: vi.fn<ExecutionContext['waitUntil']>(),
    passThroughOnException: vi.fn<ExecutionContext['passThroughOnException']>(),
    props: {},
  })
  expect(res.status).toBe(200)
  return readNativeJson(res, ApiAuthInfo)
}

describe('covers PROJ-889: auth middleware records method + credential', () => {
  const prevDev = env.DEV_USER_EMAIL
  afterEach(() => {
    env.DEV_USER_EMAIL = prevDev
  })

  test('a pk_ workspace token → method pk, with its api_tokens id and scopes', async () => {
    const { workspace, user } = await seedFixture()
    const tokenUuid = await runTestEffect(fixtureUuid)
    const raw = `pk_${tokenUuid.replaceAll('-', '')}`
    const id = await runTestEffect(fixtureUuid)
    await env.DB.prepare(
      `INSERT INTO api_tokens (id, workspace_id, user_id, name, token_hash, scopes, created_at)
			 VALUES (?, ?, ?, 'pk', ?, '["read"]', ?)`,
    )
      .bind(id, workspace.id, user.id, await hashToken(raw), currentEpochSeconds())
      .run()

    const auth = await whoami({ Authorization: `Bearer ${raw}` })
    expect(auth).toMatchObject({ credentialId: id, kind: 'agent', method: 'pk' })
    expect(auth.scopes).toContain('read')
  })

  test('a personal access token → method pat', async () => {
    const { user } = await seedFixture()
    const pat = await seedUserToken(user.id)
    const auth = await whoami({ Authorization: `Bearer ${pat}` })
    expect(auth.kind).toBe('agent')
    expect(auth.method).toBe('pat')
    expect(auth.credentialId).toBeTypeOf('string')
  })

  test('the dev bypass → method dev', async () => {
    const { user } = await seedFixture()
    env.DEV_USER_EMAIL = user.email
    await expect(whoami()).resolves.toStrictEqual({ kind: 'human', method: 'dev' })
  })
})
