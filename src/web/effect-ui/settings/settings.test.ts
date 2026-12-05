import { Context, Iterable } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { JSDOM } from 'jsdom'
import { afterAll, afterEach, assert, describe, expect, test, vi } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { runTestEffect } from '#tests/run-effect.ts'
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
import { settingsRoutes } from './routes.ts'

vi.mock(import('cloudflare:workers'), async () => {
  const stub = await import('#tests/node-worker-entrypoint.ts')
  return Object.fromEntries(Object.entries(stub))
})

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

const fixture = (email?: string): { request: SendRequest; sqlite: Database['sqlite']; oauth: KVNamespace } => {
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
    const browserRequest = new Request(new URL(path, origin), options)
    const services = await runTestEffect(makeRequestServices(browserRequest, env))
    return handler(browserRequest, Context.make(RequestServices, services))
  }
  return { request, sqlite: database.sqlite, oauth: env.OAUTH_KV }
}

const dom = new JSDOM()
const pageFrom = (html: string): Document => new dom.window.DOMParser().parseFromString(html, 'text/html')

const submit = (body: Record<string, string>, requestOrigin = origin): RequestInit => ({
  method: 'POST',
  headers: { origin: requestOrigin },
  body: new URLSearchParams(body),
})

const tokenName = 'Script <b>name</b>'
const createBody = { name: `  ${tokenName}  `, workspaceSlug: 'alpha', scope: 'readwrite', expiry: '30' }

const formAt = (page: Document | HTMLLIElement, path: string): HTMLFormElement => {
  const form = page.querySelector<HTMLFormElement>(`form[action="${path}"]`)
  assert.isNotNull(form)
  return form
}

const sendForm = async (
  request: SendRequest,
  form: HTMLFormElement,
  { fields, extras = {} }: { fields: string[]; extras?: Record<string, string> },
): Promise<Response> => {
  const action = form.getAttribute('action')
  assert.isNotNull(action)
  expect(form.method).toBe('post')
  const controls = Object.fromEntries(
    fields.map((name) => {
      const control = form.querySelector<HTMLInputElement>(`input[name="${name}"]`)
      assert.isNotNull(control)
      return [name, control.value]
    }),
  )
  return request(action, submit({ ...extras, ...controls }))
}

const verifyCreatedRow = async (sqlite: Database['sqlite'], secret: string): Promise<void> => {
  const row = sqlite
    .prepare(
      "SELECT name, token_hash, workspace_id, user_id, scopes FROM api_tokens WHERE id <> 'existing' AND workspace_id = 'alpha'",
    )
    .get()
  const hash = await sha256Hex(secret)
  expect(row).toMatchObject({
    name: tokenName,
    token_hash: hash,
    workspace_id: 'alpha',
    user_id: 'owner',
    scopes: '["read","write"]',
  })
}

const readCreatedSecret = async (created: Response): Promise<{ secret: string; returnLink: string }> => {
  const html = await created.text()
  const revelation = pageFrom(html)
  const secret = revelation.querySelector('main code')?.textContent
  const returnLink = revelation.querySelector('main a')?.getAttribute('href')
  assert(isNonEmptyText(secret))
  assert(isNonEmptyText(returnLink))
  expect({
    status: created.status,
    cache: created.headers.get('cache-control'),
    redirect: created.headers.has('location'),
    referrer: created.headers.get('referrer-policy'),
    segments: html.split(secret).length,
    secretInState: revelation.querySelector('script#state')?.textContent.includes(secret),
  }).toStrictEqual({
    status: HTTP_CREATED,
    cache: 'private, no-store',
    redirect: false,
    referrer: 'no-referrer',
    segments: 2,
    secretInState: false,
  })
  return { secret, returnLink }
}

const revokeCreatedToken = async (request: SendRequest, listing: string): Promise<void> => {
  const page = pageFrom(listing)
  const rows = page.querySelectorAll<HTMLLIElement>('main li')
  const row = [...rows].find((item) => item.querySelector('h4')?.textContent === tokenName)
  assert.isDefined(row)
  expect({
    scope: row.textContent.includes('Read + Write'),
    escaped: row.querySelector('h4 b')?.textContent,
  }).toStrictEqual({ scope: true, escaped: undefined })
  const form = formAt(row, REVOKE_TOKEN_PATH)
  const revoked = await sendForm(request, form, { fields: ['workspaceSlug', 'tokenId', 'confirm'] })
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
    const { request } = fixture()
    const response = await request(listPath)
    const page = pageFrom(await response.text())
    const create = formAt(page, CREATE_TOKEN_PATH)
    const content = page.querySelector('main')?.textContent
    expect({
      heading: page.querySelector('main h1')?.textContent,
      status: response.status,
      html: response.headers.get('content-type')?.includes('text/html'),
      token: content?.includes('Existing token'),
      foreign: content?.includes('Foreign token'),
      submit: create.querySelector('button[type="submit"]')?.textContent,
      required: create.querySelector<HTMLInputElement>('input[name="name"]')?.required,
    }).toStrictEqual({
      heading: 'Connect Claude Code',
      status: HTTP_OK,
      html: true,
      token: true,
      foreign: false,
      submit: 'Create token',
      required: true,
    })
  })

  test('creates, reveals once, lists metadata and revokes using the server-rendered forms', async () => {
    const { request, sqlite } = fixture()
    const first = await request(listPath)
    const form = formAt(pageFrom(await first.text()), CREATE_TOKEN_PATH)
    const created = await sendForm(request, form, { fields: ['workspaceSlug'], extras: createBody })
    const { secret, returnLink } = await readCreatedSecret(created)
    await verifyCreatedRow(sqlite, secret)
    const afterCreate = await request(returnLink)
    const listing = await afterCreate.text()
    expect(listing).not.toContain(secret)
    await revokeCreatedToken(request, listing)
    const afterRevoke = await request(listPath)
    const remaining = await afterRevoke.text()
    expect(remaining).not.toContain('Script')
    expect(remaining).toContain('Existing token')
  })
})

describe('native API token settings request boundaries', () => {
  afterEach(closeDatabases)

  afterAll(async () => {
    dom.window.close()
    await dispose()
  })

  test('lets members disconnect only their own application in the selected workspace', async () => {
    const { request, oauth } = fixture('member@example.test')
    const local = await seedGrant(oauth, 'local-app', { userId: 'member', workspaceId: 'alpha' })
    const otherMember = await seedGrant(oauth, 'other-member', { userId: 'owner', workspaceId: 'alpha' })
    const otherWorkspace = await seedGrant(oauth, 'foreign-app', { userId: 'member', workspaceId: 'foreign' })
    const listing = await request(listPath)
    const page = pageFrom(await listing.text())
    const { textContent: content } = page.body
    expect({
      local: content.includes('local-app.example'),
      member: content.includes('other-member.example'),
      workspace: content.includes('foreign-app.example'),
    }).toStrictEqual({ local: true, member: false, workspace: false })
    const forged = await request(
      DISCONNECT_CONNECTOR_PATH,
      submit({ workspaceSlug: 'alpha', connectorId: 'other-member', confirm: 'disconnect' }),
    )
    const form = formAt(page, DISCONNECT_CONNECTOR_PATH)
    const done = await sendForm(request, form, { fields: ['workspaceSlug', 'connectorId', 'confirm'] })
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
    const page = pageFrom(await listing.text())
    const content = page.querySelector('main')?.textContent
    expect({
      status: listing.status,
      denied: content?.includes('Only workspace owners and admins'),
      token: content?.includes('Existing token'),
      form: page.querySelector('form')?.action,
    }).toStrictEqual({ status: HTTP_OK, denied: true, token: false, form: undefined })
    const denied = await request(CREATE_TOKEN_PATH, submit(createBody))
    const forbiddenWorkspace = await request(CREATE_TOKEN_PATH, submit({ ...createBody, workspaceSlug: 'foreign' }))
    expect([denied.status, forbiddenWorkspace.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_FORBIDDEN])
  })

  test('rejects cross-origin mutations, invalid expiry and unconfirmed revocations without changing storage', async () => {
    const { request, sqlite } = fixture()
    const spoof = await request(CREATE_TOKEN_PATH, submit(createBody, 'https://other.example'))
    const unconfirmed = await request(REVOKE_TOKEN_PATH, submit({ workspaceSlug: 'alpha', tokenId: 'existing' }))
    const invalidExpiry = await request(CREATE_TOKEN_PATH, submit({ ...createBody, expiry: '999' }))
    const confirmationMessage = pageFrom(await unconfirmed.text()).querySelector('main')?.textContent
    const stored = sqlite
      .prepare('SELECT id FROM api_tokens WHERE workspace_id = ?')
      .all('alpha')
      .map(({ id }) => id)
    expect({
      spoof: spoof.status,
      revoke: unconfirmed.status,
      expiry: invalidExpiry.status,
      confirmationMessage: confirmationMessage?.includes('confirm'),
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
    const page = pageFrom(await listing.text())
    expect({
      status: listing.status,
      prompt: page.querySelector('main')?.textContent.includes('Select a workspace'),
      link: page.querySelector(`main a[href="${listPath}"]`)?.textContent,
      form: page.querySelector('form')?.action,
    }).toStrictEqual({ status: HTTP_OK, prompt: true, link: 'Alpha', form: undefined })
  })
})
