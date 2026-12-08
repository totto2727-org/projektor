import { beforeEach, describe, expect, test } from '@effect/vitest'
import { String, Predicate } from 'effect'

import { relyingPartyHost } from '#commands/oauth.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { purgeExpiredOAuthData } from '#core/api/maintenance.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedMember, seedUser, seedWorkspace } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import {
  HOST,
  browserHeaders,
  accessJwt,
  seedOAuthClientId,
  PKCE,
  authorizeUrl,
  consentTokenFrom,
  postConsent,
  connect,
  mcpCall,
  createOAuthBrowser,
} from './oauth-flow-fixture.ts'
import type { OAuthBrowser, OAuthTestContext } from './oauth-flow-fixture.ts'

const settings = async function settings(
  browser: OAuthBrowser,
  { slug, jwt }: { slug: string; jwt: string },
  revokeGrantId?: string,
): Promise<Response> {
  const path = Predicate.isNullish(revokeGrantId) ? '' : `/${revokeGrantId}`
  return fetchNativeApi(`${HOST}/api/workspaces/${slug}/connectors${path}`, {
    method: Predicate.isNullish(revokeGrantId) ? 'GET' : 'DELETE',
    headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt, 'X-Workspace-Slug': slug }),
  })
}

const hideUnredeemedConsent = async ({ browser }: OAuthTestContext): Promise<void> => {
  const workspace = await seedWorkspace()
  const email = `abandoned-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspace.id, user.id, 'member')

  const jwt = await accessJwt(browser, email)
  const clientId = await seedOAuthClientId()
  const { challenge } = PKCE
  const consentPage = await fetchNativeApi(
    authorizeUrl({ clientId, resource: `${HOST}/mcp/${workspace.id}`, challenge }),
    { headers: browserHeaders(browser, { 'Cf-Access-Jwt-Assertion': jwt }) },
  )
  const approved = await postConsent(
    browser,
    { consent_token: consentTokenFrom(await consentPage.text()), decision: 'approve' },
    jwt,
  )

  expect(approved.status).toBe(302)

  browser.clientIp = '203.0.113.244'
  const settingsResponse = await settings(browser, { slug: workspace.slug, jwt })

  await expect(settingsResponse.json()).resolves.toStrictEqual([])

  browser.clientIp = '203.0.113.245'
  await connect(browser, { email, workspaceId: workspace.id })
  browser.clientIp = '203.0.113.246'
  const grantsResponse = await settings(browser, { slug: workspace.slug, jwt })
  const grants = await grantsResponse.json<{ expiresAt: number }[]>()

  expect(grants).toHaveLength(1)
  expect(grants[0].expiresAt).toBeGreaterThan(currentEpochSeconds())
}

const revokeConnectorAccess = async ({ browser }: OAuthTestContext): Promise<void> => {
  const workspace = await seedWorkspace()
  const email = `withdraw-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspace.id, user.id, 'member')

  const { tokens } = await connect(browser, { email, workspaceId: workspace.id })

  await expect(mcpCall(workspace.id, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    200,
  )

  browser.clientIp = '203.0.113.241'
  const jwt = await accessJwt(browser, email)
  const listed = await settings(browser, { slug: workspace.slug, jwt })
  const [grant] = await listed.json<{ id: string }[]>()

  const revoked = await settings(browser, { slug: workspace.slug, jwt }, grant.id)

  expect(revoked.status).toBe(200)

  /*
   * No cache extends a revoked grant: middleware/auth.ts caches the *user*, but the
   * grant lookup that produces the props is per-request, in the provider.
   */
  await expect(mcpCall(workspace.id, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    401,
  )

  const settingsResponse = await settings(browser, { slug: workspace.slug, jwt })

  await expect(settingsResponse.json()).resolves.toStrictEqual([])
}

const isolateWorkspaceGrants = async ({ browser }: OAuthTestContext): Promise<void> => {
  const email = `two-ws-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  const first = await seedWorkspace()
  const second = await seedWorkspace()
  await seedMember(first.id, user.id, 'member')
  await seedMember(second.id, user.id, 'member')

  await connect(browser, { email, workspaceId: second.id })

  browser.clientIp = '203.0.113.242'
  const jwt = await accessJwt(browser, email)
  const listed = await settings(browser, { slug: second.slug, jwt })
  const [grant] = await listed.json<{ id: string }[]>()

  expect(isNonEmptyText(grant.id)).toBe(true)

  const settingsResponse = await settings(browser, { slug: first.slug, jwt })

  await expect(settingsResponse.json()).resolves.toStrictEqual([])

  /*
   * Revoking it from the wrong workspace would disconnect a client this page never
   * showed the user.
   */
  const crossed = await settings(browser, { slug: first.slug, jwt }, grant.id)

  expect(crossed.status).toBe(404)
}

const isolateMemberConnectors = async ({ browser }: OAuthTestContext): Promise<void> => {
  const workspace = await seedWorkspace()
  const owner = `grantee-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const other = `bystander-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const granteeUser = await seedUser(owner)
  const otherUser = await seedUser(other)
  await seedMember(workspace.id, granteeUser.id, 'member')
  await seedMember(workspace.id, otherUser.id, 'admin')

  await connect(browser, { email: owner, workspaceId: workspace.id })

  browser.clientIp = '203.0.113.243'
  /*
   * An admin, deliberately: a grant is a personal credential, so seniority in the
   * workspace does not confer visibility into it.
   */
  const settingsResponse = await settings(browser, { slug: workspace.slug, jwt: await accessJwt(browser, other) })

  await expect(settingsResponse.json()).resolves.toStrictEqual([])
}

const purgeExpiredRecords = async ({ browser }: OAuthTestContext): Promise<void> => {
  const workspace = await seedWorkspace()
  const email = `purge-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
  const user = await seedUser(email)
  await seedMember(workspace.id, user.id, 'member')
  const { tokens } = await connect(browser, { email, workspaceId: workspace.id })

  await runTestEffect(purgeExpiredOAuthData(env))

  await expect(mcpCall(workspace.id, tokens.access_token, { name: 'list_projects' })).resolves.toHaveProperty(
    'status',
    200,
  )
}

describe('oauth authorization and grant lifecycle', () => {
  beforeEach<OAuthTestContext>(async (context) => {
    context.browser = await createOAuthBrowser()
  })

  describe('settings lists and withdraws connectors (PROJ-659)', () => {
    test<OAuthTestContext>('shows the grant by the host of its client_id, not a name the client chose', async ({
      browser,
    }) => {
      const workspace = await seedWorkspace()
      const email = `settings-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`
      const user = await seedUser(email)
      await seedMember(workspace.id, user.id, 'member')

      const { clientId } = await connect(browser, {
        email,
        workspaceId: workspace.id,
        scope: 'projektor:read',
      })

      browser.clientIp = '203.0.113.240'
      const res = await settings(browser, { slug: workspace.slug, jwt: await accessJwt(browser, email) })

      expect(res.status).toBe(200)

      const grants = await res.json<{ id: string; client: string; clientId: string; scopes: string[] }[]>()

      expect(grants).toHaveLength(1)
      expect(grants[0]).toMatchObject({ clientId, scopes: ['projektor:read'], client: clientId })
      /*
       * This client's id is opaque, so it is shown verbatim. A CIMD client's id is a
       * URL, and only its host is shown — never the client_name, which the client
       * asserts about itself and nothing verifies.
       */
      expect(relyingPartyHost('https://claude.ai/.well-known/oauth-client')).toBe('claude.ai')
    })

    /*
     * PROJ-660. The library stamps expiresAt when the code is redeemed, so an abandoned
     * consent leaves a grant with none. Listing it would tell the user an application is
     * connected when it holds no credential, and the Disconnect beside it withdraws
     * nothing. This also pins the assumption the filter rests on: a grant that did
     * complete always has an expiry, because refreshTokenTTL is left at its default.
     */
    test<OAuthTestContext>('hides a consent the client never came back to redeem', async (context) => {
      expect.hasAssertions()

      await hideUnredeemedConsent(context)
    })

    test<OAuthTestContext>('withdrawing a connector kills its token on the next request', async (context) => {
      expect.hasAssertions()

      await revokeConnectorAccess(context)
    })

    test<OAuthTestContext>("keeps grants for another workspace off this workspace's page, and out of its reach", async (context) => {
      expect.hasAssertions()

      await isolateWorkspaceGrants(context)
    })

    test<OAuthTestContext>('refuses the shared PUBLIC_READ_ONLY viewer outright', async ({ browser }) => {
      /*
       * Not "returns an empty list": the shared viewer is one identity for every
       * anonymous visitor, so "your connectors" has no meaning for it. It cannot
       * consent today, which makes the list empty anyway — this asserts the endpoint
       * does not rely on that.
       */
      const workspace = await seedWorkspace()
      env.PUBLIC_READ_ONLY = 'true'
      try {
        const res = await fetchNativeApi(`${HOST}/api/workspaces/${workspace.slug}/connectors`, {
          headers: browserHeaders(browser, { 'X-Workspace-Slug': workspace.slug }),
        })

        expect(res.status).toBe(403)
      } finally {
        env.PUBLIC_READ_ONLY = undefined
      }
    })

    test<OAuthTestContext>("does not show one member's connectors to another", async (context) => {
      expect.hasAssertions()

      await isolateMemberConnectors(context)
    })
  })

  describe('the scheduled purge', () => {
    test<OAuthTestContext>('clears dead OAuth records without touching a live grant', async (context) => {
      expect.hasAssertions()

      await purgeExpiredRecords(context)
    })
  })
})
