import { String, Predicate, Schema } from 'effect'
import { assert, afterEach, describe, expect, test } from 'vite-plus/test'

import { asciiCaseInsensitivePattern } from '#contracts/ascii-case.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { generateAccessSigningKeys, signTestJwt } from './access-signing-fixture.ts'
import { env, resetCoreAuthCaches } from './fixture-api.ts'
import { authHeaders, hashToken, seedFixture, seedMember, seedToken, seedUserToken, seedWorkspace } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { ErrorMessageResponse, TokenResponse, readNativeJson } from './response-json.ts'

describe('covers PROJ-360: api_tokens.last_used_at write throttling', () => {
  test('a request within the throttle window does not rewrite a recent last_used_at', async () => {
    const fixture = await seedFixture()
    const hash = await hashToken(fixture.token)
    const now = currentEpochSeconds()
    // Inside the 60s throttle window
    const recentTimestamp = now - 30

    await env.DB.prepare('UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?')
      .bind(recentTimestamp, hash)
      .run()

    const res = await fetchNativeApi('http://localhost/auth/me', {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })
    expect(res.status).toBe(200)

    const row = await env.DB.prepare('SELECT last_used_at FROM api_tokens WHERE token_hash = ?')
      .bind(hash)
      .first<{ last_used_at: number }>()
    expect(row?.last_used_at).toBe(recentTimestamp)
  })

  test('a request outside the throttle window (or with no prior value) updates last_used_at', async () => {
    const fixture = await seedFixture()
    const hash = await hashToken(fixture.token)
    const now = currentEpochSeconds()
    // Outside the 60s throttle window
    const staleTimestamp = now - 120

    await env.DB.prepare('UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?').bind(staleTimestamp, hash).run()

    const res = await fetchNativeApi('http://localhost/auth/me', {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })
    expect(res.status).toBe(200)

    const row = await env.DB.prepare('SELECT last_used_at FROM api_tokens WHERE token_hash = ?')
      .bind(hash)
      .first<{ last_used_at: number }>()
    expect(row?.last_used_at).not.toBe(staleTimestamp)
    expect(row?.last_used_at).toBeGreaterThanOrEqual(now)
  })
})

// ---------------------------------------------------------------------------
// PROJ-274 (C1): no cached auth path can bypass scope enforcement
// ---------------------------------------------------------------------------

describe('covers PROJ-274: read-scoped token is denied write on every request', () => {
  test('read-only token gets 403 on POST /api/projects, never a cached bypass', async () => {
    const fixture = await seedFixture()
    const readOnlyToken = await seedToken(fixture.workspace.id, fixture.user.id, {
      scopes: ['read'],
    })

    const res = await fetchNativeApi(
      'http://localhost/api/projects',
      requestOptionsWithBody(
        'POST',
        {
          ...authHeaders(readOnlyToken, fixture.workspace.slug),
          'Content-Type': 'application/json',
        },
        JSON.stringify({ key: 'BLK', name: 'Blocked' }),
      ),
    )
    expect(res.status).toBe(403)
    const body = await readNativeJson(res, ErrorMessageResponse)
    expect(body.error).toMatch(asciiCaseInsensitivePattern('scope'))
  })

  test('read-only token gets a JSON-RPC scope error calling a write MCP tool, never a cached bypass', async () => {
    const fixture = await seedFixture()
    const readOnlyToken = await seedToken(fixture.workspace.id, fixture.user.id, {
      scopes: ['read'],
    })

    const res = await fetchNativeApi(
      `http://localhost/mcp/${fixture.workspace.id}`,
      requestOptionsWithBody(
        'POST',
        authHeaders(readOnlyToken, fixture.workspace.slug),
        JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: { name: 'Blocked', key: 'BLK' }, name: 'create_project' },
        }),
      ),
    )
    const bodyShape = Schema.Struct({
      error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String })),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.error).toBeDefined()
    expect(body.error?.code).toBe(-32_003)
    expect(body.error?.message).toMatch(asciiCaseInsensitivePattern('scope'))
  })

  test('workspace-scoped token used against a different member workspace returns 403 (PROJ-16 confinement)', async () => {
    const fixture = await seedFixture()
    const otherWs = await seedWorkspace(`ws2-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    await seedMember(otherWs.id, fixture.user.id, 'member')

    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: authHeaders(fixture.token, otherWs.slug),
    })
    expect(res.status).toBe(403)
  })

  /*
   * PROJ-432 folded the workspace lookup and the membership lookup into one LEFT JOIN.
   * The two failure modes it has to keep apart: no row at all is a workspace that doesn't
   * exist (404, covered above), a row with no membership is a non-member (403 — this).
   * Collapsing them would leak workspace existence, or hide it from legitimate members.
   */
  test('an existing workspace the caller is not a member of returns 403, not 404', async () => {
    const fixture = await seedFixture()
    await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
      .bind(fixture.workspace.id, fixture.user.id)
      .run()

    const res = await fetchNativeApi('http://localhost/api/issues', {
      headers: authHeaders(fixture.token, fixture.workspace.slug),
    })
    expect(res.status).toBe(403)
  })
})

// ---------------------------------------------------------------------------
// PROJ-660: the dev bypass must not cover the MCP endpoint
// ---------------------------------------------------------------------------

describe('covers PROJ-660: dev bypass and /mcp/', () => {
  afterEach(() => {
    env.DEV_USER_EMAIL = ''
  })

  /*
   * A remote MCP client only learns it needs a credential from the 401 and the
   * challenge on it. If the bypass answered here the server would be claiming it
   * wants no credential at all, and no connector flow could ever start.
   */
  test('still 401s with the RFC 9728 challenge when DEV_USER_EMAIL is set', async () => {
    const ws = await seedWorkspace()
    env.DEV_USER_EMAIL = 'dev@projektor.dev'

    const res = await fetchNativeApi(`http://localhost/mcp/${ws.id}`, {
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })

    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata=')
  })

  test('still logs a browser request in, which is what the bypass is for', async () => {
    env.DEV_USER_EMAIL = 'dev@projektor.dev'

    const res = await fetchNativeApi('http://localhost/auth/me')
    expect(res.status).toBe(200)
    const body = await readNativeJson(res, Schema.Struct({ user: Schema.Struct({ email: Schema.String }) }))
    expect(body.user.email).toBe('dev@projektor.dev')
  })
})

// ---------------------------------------------------------------------------
// PROJ-373: opt-in anonymous public-viewer fallback
// ---------------------------------------------------------------------------

describe('covers PROJ-373: PUBLIC_READ_ONLY anonymous viewer', () => {
  /*
   * Every test in this block flips PUBLIC_READ_ONLY/DEFAULT_WORKSPACE_SLUG on the shared
   * worker env — reset them so later describe blocks (which assume the defaults) don't
   * see an anonymous viewer where they expect a 401.
   */
  afterEach(() => {
    env.PUBLIC_READ_ONLY = undefined
    env.DEFAULT_WORKSPACE_SLUG = 'projektor'
  })

  test('anonymous request still 401s when PUBLIC_READ_ONLY is unset (default)', async () => {
    env.PUBLIC_READ_ONLY = undefined
    const res = await fetchNativeApi('http://localhost/auth/me')
    expect(res.status).toBe(401)
  })

  test('anonymous request is provisioned as viewer of the default workspace when PUBLIC_READ_ONLY is on', async () => {
    const slug = `proj-373-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`
    await seedWorkspace(slug)
    env.DEFAULT_WORKSPACE_SLUG = slug
    env.PUBLIC_READ_ONLY = 'true'

    const res = await fetchNativeApi('http://localhost/auth/me')
    expect(res.status).toBe(200)
    const bodyShape = Schema.Struct({
      user: Schema.Struct({ email: Schema.String }),
      workspaces: Schema.Array(Schema.Struct({ role: Schema.String, slug: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.user.email).toBe('public-viewer@projektor.local')
    const membership = body.workspaces.find((workspace) => workspace.slug === slug)
    expect(membership?.role).toBe('viewer')
  })

  test('a real CF Access session is not demoted to anonymous viewer when PUBLIC_READ_ONLY is also on', async () => {
    const keyPair = await generateAccessSigningKeys()
    const { publicJwk } = keyPair

    const domain = `proj-373-cf.example.com`
    const audience = 'proj-373-audience'
    const email = `proj-373-real-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`

    env.CF_ACCESS_TEAM_DOMAIN = domain
    env.CF_ACCESS_AUDIENCE = audience
    env.PUBLIC_READ_ONLY = 'true'
    // Reset Core's isolate-local cache before installing this case's signing key.
    await resetCoreAuthCaches()
    await env.KV.put('cf-access-certs', JSON.stringify([publicJwk]))

    const jwt = await signTestJwt(keyPair.privateKey, [
      ['exp', currentEpochSeconds() + 3600],
      ['aud', audience],
      ['iss', `https://${domain}`],
      ['email', email],
    ])

    const res = await fetchNativeApi('http://localhost/auth/me', {
      headers: { 'Cf-Access-Jwt-Assertion': jwt },
    })
    expect(res.status).toBe(200)
    const body = await readNativeJson(res, Schema.Struct({ user: Schema.Struct({ email: Schema.String }) }))
    expect(body.user.email).toBe(email)
  })

  test('anonymous viewer is blocked from writes (403), same as any viewer-role member', async () => {
    const slug = `proj-373-write-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`
    await seedWorkspace(slug)
    env.DEFAULT_WORKSPACE_SLUG = slug
    env.PUBLIC_READ_ONLY = 'true'

    const res = await fetchNativeApi('http://localhost/api/projects', {
      body: JSON.stringify({ key: 'BLK', name: 'Blocked' }),
      headers: { 'X-Workspace-Slug': slug, 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(res.status).toBe(403)
  })
})

// ---------------------------------------------------------------------------
// PROJ-79 §3: /auth endpoints
// ---------------------------------------------------------------------------

describe('covers PROJ-79: GET /auth/me', () => {
  test('returns 401 without any authentication', async () => {
    const res = await fetchNativeApi('http://localhost/auth/me')
    expect(res.status).toBe(401)
  })

  test('returns 401 with a wrong bearer token', async () => {
    const res = await fetchNativeApi('http://localhost/auth/me', {
      headers: { Authorization: 'Bearer tok_totally_fake_token' },
    })
    expect(res.status).toBe(401)
  })

  test('returns user info and workspaces with a valid token', async () => {
    const fixture = await seedFixture()
    const res = await fetchNativeApi('http://localhost/auth/me', {
      headers: { Authorization: `Bearer ${fixture.token}` },
    })
    expect(res.status).toBe(200)
    const bodyShape = Schema.Struct({
      user: Schema.Struct({ email: Schema.String, id: Schema.String }),
      workspaces: Schema.Array(Schema.Struct({ id: Schema.String, role: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.user).toMatchObject({ id: fixture.user.id, email: fixture.user.email })
    expect(Array.isArray(body.workspaces)).toBe(true)
    expect(body.workspaces.length).toBeGreaterThan(0)
    expect(body.workspaces[0].id).toBe(fixture.workspace.id)
  })

  test('returns all workspaces the user belongs to', async () => {
    const fixture = await seedFixture()
    const ws2 = await seedWorkspace(`ws2-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}`)
    await seedMember(ws2.id, fixture.user.id, 'viewer')
    const token = await seedUserToken(fixture.user.id)

    const res = await fetchNativeApi('http://localhost/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    })
    const bodyShape = Schema.Struct({
      workspaces: Schema.Array(Schema.Struct({ id: Schema.String })).pipe(Schema.mutable),
    })
    const body = await readNativeJson(res, bodyShape)
    const ids = body.workspaces.map((workspace) => workspace.id)
    expect(ids).toContain(fixture.workspace.id)
    expect(ids).toContain(ws2.id)
  })
})

// PROJ-903: PATs are minted/revoked from a human session only. The dev bypass
// (ENVIRONMENT=development + DEV_USER_EMAIL, no Authorization header) is that session here.
const humanFetch = async function humanFetch(email: string, url: string, init: RequestInit): Promise<Response> {
  const prev = env.DEV_USER_EMAIL
  env.DEV_USER_EMAIL = email
  try {
    return await fetchNativeApi(url, init)
  } finally {
    env.DEV_USER_EMAIL = prev
  }
}

describe('covers PROJ-79: POST /auth/tokens', () => {
  test('creates a personal token and returns it', async () => {
    const fixture = await seedFixture()
    const res = await humanFetch(fixture.user.email, 'http://localhost/auth/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'ci-token', workspaceId: fixture.workspace.id, scopes: ['read', 'write'] }),
    })
    expect(res.status).toBe(201)
    const body = await readNativeJson(res, TokenResponse)
    expect(body.token).toSatisfy(Predicate.isString)
    expect(body.token.length).toBeGreaterThan(0)
  })

  test('returns 400 when workspaceId is not a UUID', async () => {
    const fixture = await seedFixture()
    const res = await humanFetch(fixture.user.email, 'http://localhost/auth/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 't', workspaceId: 'not-a-uuid', scopes: ['read'] }),
    })
    expect(res.status).toBe(400)
  })

  test('returns 400 when scopes array is empty', async () => {
    const fixture = await seedFixture()
    const res = await humanFetch(fixture.user.email, 'http://localhost/auth/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 't', workspaceId: fixture.workspace.id, scopes: [] }),
    })
    expect(res.status).toBe(400)
  })

  test('returns 401 without authentication', async () => {
    const fixture = await seedFixture()
    const res = await fetchNativeApi('http://localhost/auth/tokens', {
      body: JSON.stringify({ name: 't', workspaceId: fixture.workspace.id, scopes: ['read'] }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    })
    expect(res.status).toBe(401)
  })
})

describe('covers PROJ-79: DELETE /auth/tokens/:id', () => {
  test('deletes a token the user owns and returns ok', async () => {
    const fixture = await seedFixture()

    // Create a second token to delete (cannot delete the fixture token we're using for auth)
    const createRes = await humanFetch(fixture.user.email, 'http://localhost/auth/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'to-delete', workspaceId: fixture.workspace.id, scopes: ['read'] }),
    })
    expect(createRes.status).toBe(201)

    // Retrieve the token ID by looking up the DB (the POST response only returns token value)
    const tokenRow = await env.DB.prepare('SELECT id FROM api_tokens WHERE name = ? AND workspace_id = ?')
      .bind('to-delete', fixture.workspace.id)
      .first<{ id: string }>()
    assert.isNotNull(tokenRow)

    const deleteRes = await humanFetch(fixture.user.email, `http://localhost/auth/tokens/${tokenRow.id}`, {
      method: 'DELETE',
    })
    expect(deleteRes.status).toBe(200)
    const body = await readNativeJson(deleteRes, Schema.Struct({ ok: Schema.Boolean }))
    expect(body.ok).toBe(true)
  })

  test("cannot delete another user's token (silently no-ops, returns ok)", async () => {
    /*
     * The DELETE handler scopes by user_id, so deleting another user's token
     * silently succeeds (no row deleted). This is the current behaviour — confirmed here.
     */
    const alice = await seedFixture()
    const bob = await seedFixture()

    // Bob's token: retrieve its ID
    const bobTokenRow = await env.DB.prepare('SELECT id FROM api_tokens WHERE workspace_id = ? AND user_id = ? LIMIT 1')
      .bind(bob.workspace.id, bob.user.id)
      .first<{ id: string }>()

    // Alice tries to delete Bob's token — the WHERE user_id = alice.user.id clause filters it out
    assert.exists(bobTokenRow)
    const res = await humanFetch(alice.user.email, `http://localhost/auth/tokens/${bobTokenRow.id}`, {
      method: 'DELETE',
    })
    // The endpoint returns 200 ok (no error — just no rows deleted)
    expect(res.status).toBe(200)

    // Bob's token must still exist in the DB
    const stillThere = await env.DB.prepare('SELECT id FROM api_tokens WHERE id = ?')
      .bind(bobTokenRow.id)
      .first<{ id: string }>()
    expect(stillThere).not.toBeNull()
  })

  test('returns 401 without authentication', async () => {
    const res = await fetchNativeApi(`http://localhost/auth/tokens/${await runTestEffect(fixtureUuid)}`, {
      method: 'DELETE',
    })
    expect(res.status).toBe(401)
  })
})
