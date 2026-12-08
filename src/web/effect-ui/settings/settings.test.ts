import { afterAll, afterEach, assert, describe, expect, test, vi } from '@effect/vitest'
import { Context, Effect, Iterable } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'
import { makeCoreClient } from 'projektor/core-client'

import { HTTP_BAD_REQUEST, HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { SettingsTokensSchema } from '#contracts/web-schemas/settings.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import {
  CREATE_TOKEN_PATH,
  DISCONNECT_CONNECTOR_PATH,
  HTTP_SEE_OTHER,
  REVOKE_TOKEN_PATH,
  TOKENS_PATH,
  settingsUrl,
} from './contract.ts'
import { TokenSettings } from './page.ts'

vi.doMock(import('cloudflare:workers'), async () => {
  const stub = await import('#tests/node-worker-entrypoint.ts')
  return Object.fromEntries(Object.entries(stub))
})

const { settingsRoutes } = await import('./routes.ts')

const origin = 'https://projektor.example'
const template =
  '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"><!--app-html--></div></body></html>'
type Database = ReturnType<typeof createTestDatabase>
type SendRequest = (path: string, options?: RequestInit) => Promise<Response>
const databases: Database[] = []
const listPath = settingsUrl('alpha')
const { dispose, handler } = HttpRouter.toWebHandler(
  settingsRoutes((rendered) => HtmlServer.document(template, rendered)),
  {
    disableLogger: true,
  },
)

type SettingsFixture = Readonly<{
  request: SendRequest
  sqlite: Database['sqlite']
  oauth: KVNamespace
  tokens: () => Promise<typeof SettingsTokensSchema.Type>
}>

const fixture = (email?: string): SettingsFixture => {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('owner','owner@example.test','Owner',1), ('member','member@example.test','Member',1);
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('alpha','Alpha','alpha',1), ('foreign','Foreign','foreign',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('alpha','owner','owner',1), ('alpha','member','member',1);
    INSERT INTO api_tokens (id,workspace_id,user_id,name,token_hash,scopes,created_at) VALUES ('existing','alpha','owner','Existing token','hash1','["read"]',1), ('private','foreign','owner','Foreign token','hash2','["read"]',1);
  `)
  const env = testEnvironment(database.db, email, { AUTO_JOIN_ROLE: 'none' })
  const request: SendRequest = async (path, options) => {
    const incoming = new Request(new URL(path, origin), options)
    const services = await runTestEffect(makeRequestServices(incoming, env))
    return handler(incoming, Context.make(RequestServices, services))
  }
  const tokens: SettingsFixture['tokens'] = async () => {
    const proof = { request: browserRequest(new Request(new URL(listPath, origin))), workspaceSlug: 'alpha' }
    return runTestEffect(coreResult(SettingsTokensSchema, makeCoreClient(env.CORE).webSettingsTokens(proof)))
  }
  return { request, sqlite: database.sqlite, oauth: env.OAUTH_KV, tokens }
}

const readSettings = async <A>(tokens: SettingsFixture['tokens'], read: (root: Locator.Node) => A): Promise<A> => {
  const data = await tokens()
  const host = TestHost.layer()
  return runTestEffect(
    Effect.gen(function* () {
      const { root } = yield* HtmlPlay.make(TokenSettings, { ...data, workspace: { name: 'Alpha', slug: 'alpha' } })
      return read(root.container)
      // oxlint-disable-next-line rules/no-effect-provide -- Mount token settings in the Effect UI test host and inspect the rendered controls.
    }).pipe(Effect.scoped, Effect.provide(host)),
  )
}

const submit = (body: Record<string, string>, requestOrigin = origin): RequestInit => ({
  method: 'POST',
  headers: { origin: requestOrigin },
  body: new URLSearchParams(body),
})

const tokenName = 'Script <b>name</b>'
const createBody = { name: `  ${tokenName}  `, workspaceSlug: 'alpha', scope: 'readwrite', expiry: '30' }

const formAt = (root: Locator.Node, path: string): Locator.Node =>
  Locator.get(root, Locator.and(Locator.tag('form'), Locator.attr('action', path)))

const submittedFields = (form: Locator.Node, fields: string[]): Record<string, string> => {
  expect(form.attrs?.method).toBe('post')

  return Object.fromEntries(
    fields.map((name) => {
      const field = Locator.get(form, Locator.and(Locator.tag('input'), Locator.attr('name', name)))
      const value = HtmlLocator.value(field)
      assert.isDefined(value)
      return [name, value]
    }),
  )
}

const verifyCreatedRow = async (sqlite: Database['sqlite'], secret: string): Promise<void> => {
  const row = sqlite
    .prepare(
      "SELECT name, token_hash, workspace_id, user_id, scopes FROM api_tokens WHERE id <> 'existing' AND workspace_id = 'alpha'",
    )
    .get()
  const hash = await runTestEffect(sha256Hex(secret))

  expect(row).toMatchObject({
    name: tokenName,
    token_hash: hash,
    workspace_id: 'alpha',
    user_id: 'owner',
    scopes: '["read","write"]',
  })
}

const readCreatedSecret = async (created: Response): Promise<string> => {
  const html = await created.text()
  const secret = /<code\b[^>]*>(?<secret>pk_[\da-f]{64})<\/code>/u.exec(html)?.groups?.secret
  assert(isNonEmptyText(secret))

  expect({
    status: created.status,
    cache: created.headers.get('cache-control'),
    redirect: created.headers.has('location'),
    referrer: created.headers.get('referrer-policy'),
    segments: html.split(secret).length,
  }).toStrictEqual({
    status: HTTP_CREATED,
    cache: 'private, no-store',
    redirect: false,
    referrer: 'no-referrer',
    segments: 2,
  })
  expect(html).toContain(`href="${listPath}">Return to API tokens</a>`)

  const state = /<script\b[^>]*\bid="state"[^>]*>(?<state>[\s\S]*?)<\/script>/u.exec(html)?.groups?.state
  assert.isDefined(state)

  expect(state).not.toContain(secret)

  return secret
}

const revokeCreatedToken = async (request: SendRequest, tokens: SettingsFixture['tokens']): Promise<void> => {
  const fields = await readSettings(tokens, (root) => {
    const row = Locator.all(root, HtmlLocator.role('listitem')).find((item) =>
      Locator.query(item, HtmlLocator.role('heading', { level: 4, name: tokenName })),
    )
    assert.isDefined(row)

    expect(Locator.textOf(row)).toContain('Read + Write')
    expect(Locator.all(row, Locator.tag('b'))).toStrictEqual([])

    return submittedFields(formAt(row, REVOKE_TOKEN_PATH), ['workspaceSlug', 'tokenId', 'confirm'])
  })
  const revoked = await request(REVOKE_TOKEN_PATH, submit(fields))

  expect({ status: revoked.status, redirect: revoked.headers.get('location') }).toStrictEqual({
    status: HTTP_SEE_OTHER,
    redirect: listPath,
  })
}

const closeDatabases = (): void => {
  Iterable.forEach(databases.splice(0), ({ close }) => {
    close()
  })
}

const seedGrant = async (
  oauth: KVNamespace,
  client: string,
  scope: { userId: string; workspaceId: string },
): Promise<string> => {
  const { userId, workspaceId } = scope
  const key = `grant:${userId}:${client}`
  await oauth.put(
    key,
    JSON.stringify({
      id: client,
      userId,
      clientId: `https://${client}.example`,
      scope: ['read'],
      metadata: { workspaceId },
      createdAt: 1,
      expiresAt: 2_000_000_000,
    }),
  )
  return key
}

describe('native API token settings workflow', () => {
  afterEach(closeDatabases)

  test('serves the HTML settings page with an accessible create form and only the selected workspace tokens', async () => {
    expect.hasAssertions()

    const { request, tokens } = fixture()
    const response = await request(listPath)
    const html = await response.text()

    expect({
      status: response.status,
      html: response.headers.get('content-type')?.includes('text/html'),
      cache: response.headers.get('cache-control'),
      referrer: response.headers.get('referrer-policy'),
    }).toStrictEqual({
      status: HTTP_OK,
      html: true,
      cache: 'private, no-store',
      referrer: 'same-origin',
    })
    expect(html).toMatch(/<h1\b[^>]*>Connect Claude Code<\/h1>/u)
    expect({
      exists: html.includes('Existing token'),
      expiry: html.includes('No expiry'),
      lastUsed: html.includes('Never'),
      foreign: html.includes('Foreign token'),
    }).toStrictEqual({ exists: true, expiry: true, lastUsed: true, foreign: false })

    await readSettings(tokens, (root) => {
      const create = formAt(root, CREATE_TOKEN_PATH)
      const submitButton = Locator.get(create, HtmlLocator.role('button', { name: 'Create token' }))

      expect(submitButton.attrs?.type).toBe('submit')

      const name = Locator.get(create, HtmlLocator.label('Name (required)'))

      expect(name.attrs).toMatchObject({ name: 'name', required: '' })
    })
  })

  test('creates, reveals once, lists metadata and revokes using the native routes', async () => {
    const { request, sqlite, tokens } = fixture()
    const fields = await readSettings(tokens, (root) =>
      submittedFields(formAt(root, CREATE_TOKEN_PATH), ['workspaceSlug']),
    )
    const created = await request(CREATE_TOKEN_PATH, submit({ ...createBody, ...fields }))
    const secret = await readCreatedSecret(created)
    await verifyCreatedRow(sqlite, secret)
    const afterCreate = await request(listPath)
    const listing = await afterCreate.text()

    expect(listing).not.toContain(secret)
    expect(listing).toContain('Script &lt;b&gt;name&lt;/b&gt;')
    expect(listing).not.toContain('<b>name</b>')

    await revokeCreatedToken(request, tokens)
    const afterRevoke = await request(listPath)
    const remaining = await afterRevoke.text()

    expect(remaining).not.toContain('Script')
    expect(remaining).toContain('Existing token')
  })
})

describe('native API token settings request boundaries', () => {
  afterEach(closeDatabases)

  afterAll(dispose)

  test('lets members disconnect only their own application in the selected workspace', async () => {
    const { request, oauth, tokens } = fixture('member@example.test')
    const local = await seedGrant(oauth, 'local-app', { userId: 'member', workspaceId: 'alpha' })
    const otherMember = await seedGrant(oauth, 'other-member', { userId: 'owner', workspaceId: 'alpha' })
    const otherWorkspace = await seedGrant(oauth, 'foreign-app', { userId: 'member', workspaceId: 'foreign' })
    const listing = await request(listPath)
    const content = await listing.text()

    expect({
      local: content.includes('local-app.example'),
      member: content.includes('other-member.example'),
      workspace: content.includes('foreign-app.example'),
    }).toStrictEqual({ local: true, member: false, workspace: false })

    const forged = await request(
      DISCONNECT_CONNECTOR_PATH,
      submit({ workspaceSlug: 'alpha', connectorId: 'other-member', confirm: 'disconnect' }),
    )
    const fields = await readSettings(tokens, (root) =>
      submittedFields(formAt(root, DISCONNECT_CONNECTOR_PATH), ['workspaceSlug', 'connectorId', 'confirm']),
    )
    const done = await request(DISCONNECT_CONNECTOR_PATH, submit(fields))

    expect({ forged: forged.status, status: done.status, redirect: done.headers.get('location') }).toStrictEqual({
      forged: HTTP_NOT_FOUND,
      status: HTTP_SEE_OTHER,
      redirect: listPath,
    })

    const grants = await Promise.all([oauth.get(local), oauth.get(otherMember), oauth.get(otherWorkspace)])

    expect(grants.map(Boolean)).toStrictEqual([false, true, true])
  })

  test('retains Core authorization for members and cross-workspace requests', async () => {
    const { request } = fixture('member@example.test')
    const listing = await request(listPath)
    const content = await listing.text()

    expect({
      status: listing.status,
      denied: content.includes('Only workspace owners and admins'),
      token: content.includes('Existing token'),
      form: /<form\b/u.test(content),
    }).toStrictEqual({ status: HTTP_OK, denied: true, token: false, form: false })

    const denied = await request(CREATE_TOKEN_PATH, submit(createBody))
    const forbiddenWorkspace = await request(CREATE_TOKEN_PATH, submit({ ...createBody, workspaceSlug: 'foreign' }))

    expect([denied.status, forbiddenWorkspace.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_FORBIDDEN])
  })

  test('rejects cross-origin mutations, invalid expiry and unconfirmed revocations without changing storage', async () => {
    const { request, sqlite } = fixture()
    const spoof = await request(CREATE_TOKEN_PATH, submit(createBody, 'https://other.example'))
    const unconfirmed = await request(REVOKE_TOKEN_PATH, submit({ workspaceSlug: 'alpha', tokenId: 'existing' }))
    const invalidExpiry = await request(CREATE_TOKEN_PATH, submit({ ...createBody, expiry: '999' }))
    const confirmationMessage = await unconfirmed.text()
    const stored = sqlite
      .prepare('SELECT id FROM api_tokens WHERE workspace_id = ?')
      .all('alpha')
      .map(({ id }) => id)

    expect({
      spoof: spoof.status,
      revoke: unconfirmed.status,
      expiry: invalidExpiry.status,
      confirmationMessage: confirmationMessage.includes('confirm its revocation'),
      stored,
    }).toStrictEqual({
      spoof: HTTP_FORBIDDEN,
      revoke: HTTP_BAD_REQUEST,
      expiry: HTTP_BAD_REQUEST,
      confirmationMessage: true,
      stored: ['existing'],
    })
  })

  test('selects a workspace explicitly when several are available', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec(
      "INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('foreign','owner','owner',1)",
    )
    const listing = await request(TOKENS_PATH)
    const html = await listing.text()

    expect(listing.status).toBe(HTTP_OK)
    expect(html).toContain('Select a workspace')
    expect(html).toContain(`href="${listPath}">Alpha</a>`)
    expect(html).not.toMatch(/<form\b/u)
  })
})
