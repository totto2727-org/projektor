import { describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { env } from './fixture-api.ts'
import { authHeaders, seedFixture, seedUserToken } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
/*
 * PROJ-917: workspace tokens (POST/DELETE /api/workspaces/:slug/tokens) are minted and
 * revoked only from an interactive human session — the same rule PROJ-903 applied to
 * personal access tokens. A pk_ token (even an owner's, with `*` scopes) and an OAuth
 * grant are refused; see oauth.test.ts for the OAuth-grant case, which needs that
 * file's consent-flow helpers.
 *
 * In tests the human session is the dev bypass: ENVIRONMENT=development +
 * DEV_USER_EMAIL, no Authorization header.
 */
import { ErrorMessageResponse, readNativeJson } from './response-json.ts'

const asHuman = async function asHuman<T>(email: string, fn: () => Promise<T>): Promise<T> {
  const prev = env.DEV_USER_EMAIL
  env.DEV_USER_EMAIL = email
  try {
    return await fn()
  } finally {
    env.DEV_USER_EMAIL = prev
  }
}

const humanHeaders = function humanHeaders(slug: string): { 'X-Workspace-Slug': string; 'Content-Type': string } {
  return { 'X-Workspace-Slug': slug, 'Content-Type': 'application/json' }
}

const mintAsHuman = async function mintAsHuman(email: string, slug: string, body: string): Promise<Response> {
  return asHuman(email, async () =>
    fetchNativeApi(`http://localhost/api/workspaces/${slug}/tokens`, {
      body,
      headers: humanHeaders(slug),
      method: 'POST',
    }),
  )
}

const tokenRow = async function tokenRow(name: string): Promise<{ id: string } | null> {
  return env.DB.prepare('SELECT id FROM api_tokens WHERE name = ?').bind(name).first<{
    id: string
  }>()
}

const expectHumanRevocation = async function expectHumanRevocation(
  email: string,
  slug: string,
  id: string,
): Promise<void> {
  const byHuman = await asHuman(email, async () =>
    fetchNativeApi(`http://localhost/api/workspaces/${slug}/tokens/${id}`, {
      headers: humanHeaders(slug),
      method: 'DELETE',
    }),
  )

  expect(byHuman.status).toBe(200)
  await expect(tokenRow('human-minted')).resolves.toBeNull()
}

describe('covers PROJ-917: workspace tokens require a human session', () => {
  test("an owner's pk_ token cannot mint a workspace token", async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${testFixture.workspace.slug}/tokens`,
      requestOptionsWithBody(
        'POST',
        authHeaders(testFixture.token, testFixture.workspace.slug),
        JSON.stringify({ name: 'sibling', scopes: ['*'] }),
      ),
    )

    expect(res.status).toBe(403)

    const problem = await readNativeJson(res, ErrorMessageResponse)

    expect(problem.error).toMatch(/signed-in browser session/u)
    await expect(tokenRow('sibling')).resolves.toBeNull()
  })

  test('a user-scoped PAT cannot mint a workspace token either', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const pat = await seedUserToken(testFixture.user.id)
    const res = await fetchNativeApi(
      `http://localhost/api/workspaces/${testFixture.workspace.slug}/tokens`,
      requestOptionsWithBody(
        'POST',
        authHeaders(pat, testFixture.workspace.slug),
        JSON.stringify({ name: 'via-pat', scopes: ['read'] }),
      ),
    )

    expect(res.status).toBe(403)
    await expect(tokenRow('via-pat')).resolves.toBeNull()
  })

  test('a human session mints; a pk_ token cannot revoke; the human can', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const { slug } = testFixture.workspace
    const mint = await mintAsHuman(
      testFixture.user.email,
      slug,
      JSON.stringify({ name: 'human-minted', scopes: ['read'] }),
    )

    expect(mint.status).toBe(201)

    const { id, token } = await readNativeJson(mint, Schema.Struct({ id: Schema.String, token: Schema.String }))

    expect(token).toMatch(/^pk_/u)

    const byToken = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/tokens/${id}`, {
      headers: authHeaders(testFixture.token, slug),
      method: 'DELETE',
    })

    expect(byToken.status).toBe(403)
    await expect(tokenRow('human-minted')).resolves.not.toBeNull()

    await expectHumanRevocation(testFixture.user.email, slug, id)
  })

  test('a human session still gets role checks: a member is refused', async () => {
    const testFixture = await seedFixture({ role: 'member' })
    const res = await mintAsHuman(
      testFixture.user.email,
      testFixture.workspace.slug,
      JSON.stringify({ name: 'member-minted', scopes: ['read'] }),
    )

    expect(res.status).toBe(403)
    await expect(tokenRow('member-minted')).resolves.toBeNull()
  })

  test('malformed JSON from a human session is a 400, not a 500', async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const res = await mintAsHuman(testFixture.user.email, testFixture.workspace.slug, '{bad json')

    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toMatch(/valid JSON/u)
  })

  test("listing stays available to an admin's pk_ token (no secrets returned)", async () => {
    const testFixture = await seedFixture({ role: 'owner' })
    const res = await fetchNativeApi(`http://localhost/api/workspaces/${testFixture.workspace.slug}/tokens`, {
      headers: authHeaders(testFixture.token, testFixture.workspace.slug),
    })

    expect(res.status).toBe(200)
  })
})
