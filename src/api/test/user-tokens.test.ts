import { assert, describe, expect, test } from '@effect/vitest'
import { Predicate } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds, SECONDS_PER_HOUR } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedFixture,
  seedGroupGrant,
  seedMember,
  seedProject,
  seedUser,
  seedUserToken,
  seedWorkspace,
} from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
/**
 * PROJ-91 — User-scoped API tokens
 *
 * Coverage:
 *  1. User-scoped token can read+write in a workspace the user IS a member of.
 *  2. User-scoped token is rejected (403) for a workspace the user is NOT a member of.
 *  3. Workspace-scoped token is still confined to its workspace (regression).
 *  4. POST /auth/tokens without workspaceId mints a user-scoped token (NULL in DB).
 */
import { ErrorMessageResponse, IdResponse, TokenResponse, readNativeJson } from './response-json.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const getIssues = async function getIssues(token: string, slug: string): Promise<Response> {
  return fetchNativeApi('http://localhost/api/issues', { headers: authHeaders(token, slug) })
}

const postIssue = async function postIssue(
  token: string,
  slug: string,
  issue: Readonly<{ projectId: string; title: string }>,
): Promise<Response> {
  return fetchNativeApi('http://localhost/api/issues', {
    body: JSON.stringify(issue),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

// ---------------------------------------------------------------------------
// §1: User-scoped token access for member workspaces
// ---------------------------------------------------------------------------

type TestData = Readonly<{
  projectId: string
  slug: string
  userId: string
  userToken: string
}>

const seedTestData = async function seedTestData(): Promise<TestData> {
  const wsUuid = await runTestEffect(fixtureUuid)
  const ws = await seedWorkspace(`ws-${wsUuid.slice(0, 8)}`)
  const { slug } = ws
  const userUuid = await runTestEffect(fixtureUuid)
  const user = await seedUser(`u-${userUuid.slice(0, 8)}@example.com`)
  const userId = user.id
  await seedMember(ws.id, userId, 'member')
  const userToken = await seedUserToken(userId)
  const projectIdResult = await seedProject(ws.id)
  const projectId = projectIdResult.id
  await seedGroupGrant(ws.id, userId, projectId)
  return { projectId, slug, userId, userToken }
}

describe('covers PROJ-91: user-scoped token — member workspace', () => {
  test('can read issues in a workspace the user is a member of', async () => {
    const { slug, userToken } = await seedTestData()
    const res = await getIssues(userToken, slug)

    expect(res.status).toBe(200)
  })

  test('can write (create issue) in a workspace the user is a member of', async () => {
    const { projectId, slug, userToken } = await seedTestData()
    const res = await postIssue(userToken, slug, { projectId, title: 'user-token write test' })

    expect(res.status).toBe(201)

    const body = await readNativeJson(res, IdResponse)

    expect(isNonEmptyText(body.id)).toBe(true)
  })

  test('works across multiple workspaces the user belongs to', async () => {
    const { userId, userToken } = await seedTestData()
    const ws2Uuid = await runTestEffect(fixtureUuid)
    const ws2 = await seedWorkspace(`ws2-${ws2Uuid.slice(0, 8)}`)
    await seedMember(ws2.id, userId, 'viewer')

    // Same user-scoped token, different workspace
    const res = await getIssues(userToken, ws2.slug)

    expect(res.status).toBe(200)
  })
})

// ---------------------------------------------------------------------------
// §2: User-scoped token rejected for non-member workspaces
// ---------------------------------------------------------------------------

describe('covers PROJ-91: user-scoped token — non-member workspace', () => {
  test('returns 403 when user is not a member of the target workspace', async () => {
    const ws1Uuid = await runTestEffect(fixtureUuid)
    const ws1 = await seedWorkspace(`ws1-${ws1Uuid.slice(0, 8)}`)
    const userUuid = await runTestEffect(fixtureUuid)
    const user = await seedUser(`u-${userUuid.slice(0, 8)}@example.com`)
    await seedMember(ws1.id, user.id, 'member')
    const userToken = await seedUserToken(user.id)

    // In ws2, the user has NO membership
    const ws2Uuid = await runTestEffect(fixtureUuid)
    const ws2 = await seedWorkspace(`ws2-${ws2Uuid.slice(0, 8)}`)

    const res = await getIssues(userToken, ws2.slug)

    expect(res.status).toBe(403)
  })
})

// ---------------------------------------------------------------------------
// §3: Workspace-scoped token regression — still confined to its workspace
// ---------------------------------------------------------------------------

describe('covers PROJ-91: workspace-scoped token regression', () => {
  test('workspace-scoped token is blocked from a different workspace even if user is a member', async () => {
    // Token is scoped to fixture.workspace
    const fixture = await seedFixture()

    // Add the same user to a second workspace
    const ws2Uuid = await runTestEffect(fixtureUuid)
    const ws2 = await seedWorkspace(`ws2-${ws2Uuid.slice(0, 8)}`)
    await seedMember(ws2.id, fixture.user.id, 'member')

    // Use the ws1-scoped token to access ws2 → must be 403
    const res = await getIssues(fixture.token, ws2.slug)

    expect(res.status).toBe(403)
  })

  test('workspace-scoped token still works in its own workspace', async () => {
    const fixture = await seedFixture()
    const res = await getIssues(fixture.token, fixture.workspace.slug)

    expect(res.status).toBe(200)
  })
})

// ---------------------------------------------------------------------------
// §4: Minting user-scoped tokens via POST /auth/tokens
// ---------------------------------------------------------------------------

/*
 * PROJ-903: minting happens from an interactive human session. In tests that's the
 * dev bypass: ENVIRONMENT=development + DEV_USER_EMAIL, no Authorization header.
 */
const asHuman = async function asHuman<T>(email: string, fn: () => Promise<T>): Promise<T> {
  const prev = env.DEV_USER_EMAIL
  env.DEV_USER_EMAIL = email
  try {
    return await fn()
  } finally {
    env.DEV_USER_EMAIL = prev
  }
}

const mintAsHuman = async function mintAsHuman(email: string, body: unknown): Promise<Response> {
  return asHuman(email, async () =>
    fetchNativeApi('http://localhost/auth/tokens', {
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }),
  )
}

describe('covers PROJ-91: POST /auth/tokens — user-scoped minting', () => {
  test('omitting workspaceId and expiresAt creates a nonexpiring user-scoped token', async () => {
    const fixture = await seedFixture()
    const res = await mintAsHuman(fixture.user.email, {
      name: 'my-user-token',
      scopes: ['read', 'write'],
    })

    expect(res.status).toBe(201)

    const body = await readNativeJson(res, TokenResponse)

    expect(body.token).toSatisfy(Predicate.isString)

    const row = await env.DB.prepare('SELECT workspace_id, expires_at FROM api_tokens WHERE name = ? AND user_id = ?')
      .bind('my-user-token', fixture.user.id)
      .first<{ workspace_id: string | null; expires_at: number | null }>()

    expect(row?.workspace_id).toBeNull()
    expect(row?.expires_at).toBeNull()
  })

  test("minted user-scoped token can authenticate against the user's workspace", async () => {
    const fixture = await seedFixture()
    const mintRes = await mintAsHuman(fixture.user.email, {
      name: 'cross-ws-token',
      scopes: ['*'],
    })

    expect(mintRes.status).toBe(201)

    const { token: newToken } = await readNativeJson(mintRes, TokenResponse)

    const res = await getIssues(newToken, fixture.workspace.slug)

    expect(res.status).toBe(200)
  })

  test('providing workspaceId creates a token confined to that workspace', async () => {
    const fixture = await seedFixture()
    const other = await seedWorkspace()
    await seedMember(other.id, fixture.user.id, 'member')
    const expiresAt = currentEpochSeconds() + SECONDS_PER_HOUR
    const res = await mintAsHuman(fixture.user.email, {
      name: 'ws-scoped',
      workspaceId: fixture.workspace.id,
      scopes: ['read'],
      expiresAt,
    })

    expect(res.status).toBe(201)

    const { token: minted } = await readNativeJson(res, TokenResponse)

    const row = await env.DB.prepare('SELECT workspace_id, expires_at FROM api_tokens WHERE name = ? AND user_id = ?')
      .bind('ws-scoped', fixture.user.id)
      .first<{ workspace_id: string | null; expires_at: number | null }>()

    expect(row?.workspace_id).toBe(fixture.workspace.id)
    expect(row?.expires_at).toBe(expiresAt)

    const result = await getIssues(minted, fixture.workspace.slug)

    expect(result.status).toBe(200)

    const resolvedValue = await getIssues(minted, other.slug)

    expect(resolvedValue.status).toBe(403)
  })
})

describe('covers PROJ-903: only a human session can mint or revoke a PAT', () => {
  test('a workspace-confined pk_ token cannot mint a PAT (no confinement escape)', async () => {
    const fixture = await seedFixture()
    const res = await fetchNativeApi(
      'http://localhost/auth/tokens',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${fixture.token}`, 'Content-Type': 'application/json' },
        JSON.stringify({ name: 'escape', scopes: ['*'] }),
      ),
    )

    expect(res.status).toBe(403)

    const body = await readNativeJson(res, ErrorMessageResponse)

    expect(body.error).toMatch(/signed-in browser session/u)

    const row = await env.DB.prepare('SELECT id FROM api_tokens WHERE name = ?').bind('escape').first()

    expect(row).toBeNull()
  })

  test('a user-scoped PAT cannot mint another PAT either', async () => {
    const fixture = await seedFixture()
    const pat = await seedUserToken(fixture.user.id)
    const res = await fetchNativeApi(
      'http://localhost/auth/tokens',
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${pat}`, 'Content-Type': 'application/json' },
        JSON.stringify({ name: 'chain', scopes: ['*'] }),
      ),
    )

    expect(res.status).toBe(403)
  })

  test('a bearer token cannot revoke a PAT; a human session can', async () => {
    const fixture = await seedFixture()
    const mint = await mintAsHuman(fixture.user.email, { name: 'to-revoke', scopes: ['read'] })

    expect(mint.status).toBe(201)

    const row = await env.DB.prepare('SELECT id FROM api_tokens WHERE name = ? AND user_id = ?')
      .bind('to-revoke', fixture.user.id)
      .first<{ id: string }>()
    assert.isNotNull(row)
    const { id } = row

    const byToken = await fetchNativeApi(`http://localhost/auth/tokens/${id}`, {
      headers: { Authorization: `Bearer ${fixture.token}` },
      method: 'DELETE',
    })

    expect(byToken.status).toBe(403)

    const byHuman = await asHuman(fixture.user.email, async () =>
      fetchNativeApi(`http://localhost/auth/tokens/${id}`, { method: 'DELETE' }),
    )

    expect(byHuman.status).toBe(200)
  })
})
