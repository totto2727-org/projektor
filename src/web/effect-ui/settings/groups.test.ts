import { Context } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { JSDOM } from 'jsdom'
import { afterAll, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { featureDatabase } from '@/features/planning/action-test-fixture.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import {
  ADD_MEMBER_PATH,
  CREATE_GROUP_PATH,
  DELETE_GROUP_PATH,
  DESCRIBE_GROUP_PATH,
  GROUPS_PATH,
  REMOVE_GRANT_PATH,
  REMOVE_MEMBER_PATH,
  RENAME_GROUP_PATH,
  SET_GRANT_PATH,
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

describe('native group access settings', () => {
  test('lists available workspace members, adds one and removes them again', async () => {
    const { request, sqlite } = fixture()
    const response = await request(listPath)
    const page = await pageFrom(response)
    const selector = `form[action="${ADD_MEMBER_PATH}"]:has(input[name="groupId"][value="local"]) select[name="userId"] option`
    const options = [...page.querySelectorAll<HTMLOptionElement>(selector)]
    const input = { groupId: 'local', userId: 'u1' }
    const added = await request(ADD_MEMBER_PATH, post(input))
    const updated = await request(listPath)
    const withMember = await pageFrom(updated)
    const removing = withMember.querySelector(`form[action="${REMOVE_MEMBER_PATH}"] input[value="u1"]`)
    const denied = await request(REMOVE_MEMBER_PATH, post(input, 'https://other.example'))
    const removed = await request(REMOVE_MEMBER_PATH, post(input))
    const remaining = sqlite
      .prepare("SELECT user_id FROM user_group_members WHERE group_id = 'local' ORDER BY user_id")
      .all()
    expect(options.map(({ value }) => value)).toStrictEqual(['', 'u1'])
    expect(removing).not.toBeNull()
    expect([added.status, denied.status, removed.status]).toStrictEqual([
      HTTP_SEE_OTHER,
      HTTP_FORBIDDEN,
      HTTP_SEE_OTHER,
    ])
    expect(remaining.map(({ user_id }) => user_id)).toStrictEqual(['member'])
  })

  test('sets, updates and removes a project grant, rejecting a foreign workspace project', async () => {
    const { request, sqlite } = fixture()
    const input = { groupId: 'local', projectId: 'p1' }
    const set = await request(SET_GRANT_PATH, post({ ...input, role: 'viewer' }))
    const update = await request(SET_GRANT_PATH, post({ ...input, role: 'member' }))
    const listing = await request(listPath)
    const page = await pageFrom(listing)
    const removeForm = page.querySelector(`form[action="${REMOVE_GRANT_PATH}"]`)
    const foreign = await request(SET_GRANT_PATH, post({ ...input, projectId: 'foreign', role: 'admin' }))
    const before = sqlite.prepare("SELECT project_id, role FROM group_project_grants WHERE group_id = 'local'").all()
    const removed = await request(REMOVE_GRANT_PATH, post(input))
    const after = sqlite.prepare("SELECT project_id FROM group_project_grants WHERE group_id = 'local'").all()
    expect([set.status, update.status, foreign.status, removed.status]).toStrictEqual([
      HTTP_SEE_OTHER,
      HTTP_SEE_OTHER,
      HTTP_NOT_FOUND,
      HTTP_SEE_OTHER,
    ])
    expect(removeForm?.querySelector('input[name="projectId"]')?.getAttribute('value')).toBe('p1')
    expect(before.map(({ project_id, role }) => [project_id, role])).toStrictEqual([['p1', 'member']])
    expect(after).toStrictEqual([])
  })
})

describe('native workspace members overview', () => {
  afterAll(restore)

  test('shows workspace roles and group access with ordinary links for an admin', async () => {
    const { request } = fixture()
    const directory = await request(listPath)
    const fromGroups = await pageFrom(directory)
    const membersUrl = groupsUrl('alpha', 'members')
    const link = fromGroups.querySelector<HTMLAnchorElement>(`nav a[href="${membersUrl}"]`)
    const response = await request(membersUrl)
    const page = await pageFrom(response)
    const rows = [...page.querySelectorAll('main li')].map(({ textContent }) => textContent)
    expect(link?.textContent).toBe('Members')
    expect(response.status).toBe(HTTP_OK)
    expect(page.querySelector('nav a[aria-current="page"]')?.getAttribute('href')).toBe(membersUrl)
    expect(rows).toStrictEqual(
      expect.arrayContaining([
        expect.stringMatching(/member@example.test.*Groups: Operations/u),
        expect.stringMatching(/owner@example.test.*All projects/u),
      ]),
    )
  })

  test('does not disclose the roster to members and rejects invalid view names', async () => {
    const { request } = fixture('member@example.test')
    const response = await request(groupsUrl('alpha', 'members'))
    const page = await pageFrom(response)
    const invalid = await request(`${listPath}&view=invalid`)
    expect(response.status).toBe(HTTP_OK)
    expect(page.querySelector('main h1')?.textContent).toBe('Groups')
    expect(page.body.textContent).not.toContain('owner@example.test')
    expect(invalid.status).toBe(HTTP_BAD_REQUEST)
  })
})
