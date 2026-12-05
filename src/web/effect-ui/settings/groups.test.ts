import { Context } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { JSDOM } from 'jsdom'
import { afterAll, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { featureDatabase } from '@/features/planning/action-test-fixture.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import {
  CREATE_GROUP_PATH,
  DELETE_GROUP_PATH,
  DESCRIBE_GROUP_PATH,
  GROUPS_PATH,
  RENAME_GROUP_PATH,
  groupsUrl,
} from './groups-contract.ts'
import { settingsRoutes } from './routes.ts'

const origin = 'https://projektor.example'
const template =
  '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"><!--app-html--></div></body></html>'
const { dispose, handler } = HttpRouter.toWebHandler(
  settingsRoutes((rendered) => HtmlServer.document(template, rendered)),
  { disableLogger: true },
)
const dom = new JSDOM()
const listPath = groupsUrl('alpha')
interface SettingsFixture {
  request: (path: string, options?: RequestInit) => Promise<Response>
  sqlite: ReturnType<typeof featureDatabase>['sqlite']
}

const fixture = (email?: string): SettingsFixture => {
  const { db, sqlite } = featureDatabase()
  sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('member','member@example.test','Member',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w1','member','member',1);
    INSERT INTO user_groups (id,workspace_id,name,description,created_at) VALUES
      ('local','w1','Operations','Current description',1), ('hidden','w1','Unassigned',NULL,1), ('foreign','w2','Private group',NULL,1);
    INSERT INTO user_group_members (group_id,user_id,added_at,added_by) VALUES ('local','member',1,'u1');
  `)
  const env = testEnvironment(db, email, { AUTO_JOIN_ROLE: 'none' })
  const request: SettingsFixture['request'] = async (path, options) => {
    const browserRequest = new Request(new URL(path, origin), options)
    const services = await runTestEffect(makeRequestServices(browserRequest, env))
    return handler(browserRequest, Context.make(RequestServices, services))
  }
  return { request, sqlite }
}

const pageFrom = async (response: Response): Promise<Document> => {
  const html = await response.text()
  return new dom.window.DOMParser().parseFromString(html, 'text/html')
}
const post = (fields: Record<string, string>, source = origin): RequestInit => ({
  method: 'POST',
  headers: { origin: source },
  body: new URLSearchParams({ workspaceSlug: 'alpha', ...fields }),
})

const formMethods = (page: Document, paths: string[]): (string | undefined)[] =>
  paths.map((path) => page.querySelector<HTMLFormElement>(`form[action="${path}"]`)?.method)

const descriptionOf = (sqlite: SettingsFixture['sqlite'], id: string): unknown => {
  const { description } = sqlite.prepare('SELECT description FROM user_groups WHERE id = ?').get(id) ?? {}
  return description
}

const restore = async (): Promise<void> => {
  dom.window.close()
  await dispose()
}

describe('native workspace group settings', () => {
  afterAll(restore)

  test('renders owner controls and shows only the selected workspace groups', async () => {
    const { request } = fixture()
    const response = await request(listPath)
    const page = await pageFrom(response)
    const { textContent } = page.body
    expect({
      status: response.status,
      heading: page.querySelector('h1')?.textContent,
      local: textContent.includes('Operations'),
      private: textContent.includes('Private group'),
      methods: formMethods(page, [CREATE_GROUP_PATH, RENAME_GROUP_PATH, DESCRIBE_GROUP_PATH, DELETE_GROUP_PATH]),
    }).toStrictEqual({
      status: HTTP_OK,
      heading: 'Groups',
      local: true,
      private: false,
      methods: ['post', 'post', 'post', 'post'],
    })
  })

  test('shows members only their own groups and denies forged writes', async () => {
    const { request } = fixture('member@example.test')
    const listing = await request(listPath)
    const page = await pageFrom(listing)
    const { textContent } = page.body
    const mutation = await request(RENAME_GROUP_PATH, post({ groupId: 'local', name: 'Forgery' }))
    expect({
      read: listing.status,
      write: mutation.status,
      own: textContent.includes('Operations'),
      other: textContent.includes('Unassigned'),
      form: page.querySelector('form')?.method,
    }).toStrictEqual({ read: HTTP_OK, write: HTTP_FORBIDDEN, own: true, other: false, form: undefined })
  })

  test('creates, renames and clears group descriptions through authoritative Core commands', async () => {
    const { request, sqlite } = fixture()
    const created = await request(CREATE_GROUP_PATH, post({ name: '  New group  ' }))
    const renamed = await request(RENAME_GROUP_PATH, post({ groupId: 'local', name: 'Updated operations' }))
    const described = await request(DESCRIBE_GROUP_PATH, post({ groupId: 'local', description: '  Edit  ' }))
    const description = descriptionOf(sqlite, 'local')
    const cleared = await request(DESCRIBE_GROUP_PATH, post({ groupId: 'local', description: '   ' }))
    const listing = await request(listPath)
    const page = await pageFrom(listing)
    const { textContent } = page.body
    const statuses = [created, renamed, described, cleared].map((response) => response.status)
    expect(statuses).toStrictEqual([HTTP_SEE_OTHER, HTTP_SEE_OTHER, HTTP_SEE_OTHER, HTTP_SEE_OTHER])
    expect({
      redirect: created.headers.get('location'),
      description,
      updated: textContent.includes('Updated operations'),
      created: textContent.includes('New group'),
    }).toStrictEqual({ redirect: listPath, description: 'Edit', updated: true, created: true })
    expect(descriptionOf(sqlite, 'local')).toBeNull()
  })

  test('requires origin and confirmation before deleting a group from its selected workspace', async () => {
    const { request, sqlite } = fixture()
    const confirmation = { groupId: 'local', confirm: 'delete' }
    const unconfirmed = await request(DELETE_GROUP_PATH, post({ groupId: 'local' }))
    const crossOrigin = await request(DELETE_GROUP_PATH, post(confirmation, 'https://other.example'))
    const foreign = await request(DELETE_GROUP_PATH, post({ ...confirmation, workspaceSlug: 'beta' }))
    const removed = await request(DELETE_GROUP_PATH, post(confirmation))
    const rows = sqlite.prepare('SELECT id FROM user_groups ORDER BY id').all()
    expect([unconfirmed.status, crossOrigin.status, foreign.status, removed.status]).toStrictEqual([
      HTTP_BAD_REQUEST,
      HTTP_FORBIDDEN,
      HTTP_FORBIDDEN,
      HTTP_SEE_OTHER,
    ])
    expect(rows.map(({ id }) => id)).toStrictEqual(['foreign', 'hidden'])
    expect(removed.headers.get('location')).toBe(listPath)
  })

  test('keeps explicit workspace selection inside group settings', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec("INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w2','u1','owner',1)")
    const response = await request(GROUPS_PATH)
    const page = await pageFrom(response)
    expect({ alpha: page.querySelector(`a[href="${listPath}"]`)?.textContent, status: response.status }).toStrictEqual({
      alpha: 'Alpha',
      status: HTTP_OK,
    })
  })
})
