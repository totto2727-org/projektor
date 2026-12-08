import { afterAll, assert, describe, expect, test } from '@effect/vitest'
import { Context, Effect } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'
import { makeCoreClient } from 'projektor/core-client'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { SettingsGroupsSchema } from '#contracts/web-schemas/settings.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { featureDatabase } from '@/test/feature-fixture.ts'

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
import { MembersPage } from './groups-members.ts'
import { GroupsPage } from './groups-page.ts'
import { settingsRoutes } from './routes.ts'

const origin = 'https://projektor.example'
const template =
  '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"><!--app-html--></div></body></html>'
const { dispose, handler } = HttpRouter.toWebHandler(
  settingsRoutes((rendered) => HtmlServer.document(template, rendered)),
  { disableLogger: true },
)
const listPath = groupsUrl('alpha')
interface SettingsFixture {
  request: (path: string, options?: RequestInit) => Promise<Response>
  groups: () => Promise<typeof SettingsGroupsSchema.Type>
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
    const incoming = new Request(new URL(path, origin), options)
    const services = await runTestEffect(makeRequestServices(incoming, env))
    return handler(incoming, Context.make(RequestServices, services))
  }
  const groups = async (): Promise<typeof SettingsGroupsSchema.Type> => {
    const proof = browserRequest(new Request(new URL(listPath, origin)))
    return runTestEffect(coreResult(SettingsGroupsSchema, makeCoreClient(env.CORE).webSettingsGroups(proof, 'w1')))
  }
  return { request, groups, sqlite }
}

const inspectPage = async (
  component: typeof GroupsPage | typeof MembersPage,
  groups: SettingsFixture['groups'],
  inspect: (root: Locator.Node) => void,
): Promise<void> => {
  const data = await groups()
  const host = TestHost.layer()
  await runTestEffect(
    Effect.gen(function* () {
      const { root } = yield* HtmlPlay.make(component, { data, workspace: { name: 'Alpha', slug: 'alpha' } })
      inspect(root.container)
      // oxlint-disable-next-line rules/no-effect-provide -- Mount the groups component in the Effect UI test host for DOM assertions.
    }).pipe(Effect.scoped, Effect.provide(host)),
  )
}

const post = (fields: Record<string, string>, source = origin): RequestInit => ({
  method: 'POST',
  headers: { origin: source },
  body: new URLSearchParams({ workspaceSlug: 'alpha', ...fields }),
})

const formAt = (path: string): Locator.Locator => Locator.and(Locator.tag('form'), Locator.attr('action', path))

const descriptionOf = (sqlite: SettingsFixture['sqlite'], id: string): unknown =>
  sqlite.prepare('SELECT description FROM user_groups WHERE id = ?').get(id)?.description

describe('native workspace group settings', () => {
  test('renders owner controls and shows only the selected workspace groups', async () => {
    expect.hasAssertions()

    const { request, groups } = fixture()
    const response = await request(listPath)
    const html = await response.text()

    expect({
      status: response.status,
      cache: response.headers.get('cache-control'),
      referrer: response.headers.get('referrer-policy'),
    }).toStrictEqual({ status: HTTP_OK, cache: 'private, no-store', referrer: 'same-origin' })
    expect(html).toContain('Operations')
    expect(html).not.toContain('Private group')

    await inspectPage(GroupsPage, groups, (root) => {
      expect(Locator.get(root, HtmlLocator.role('heading', { level: 1, name: 'Groups' }))).toBeDefined()

      const paths = [CREATE_GROUP_PATH, RENAME_GROUP_PATH, DESCRIBE_GROUP_PATH, DELETE_GROUP_PATH]

      expect(paths.map((path) => Locator.all(root, formAt(path)).map(({ attrs }) => attrs?.method))).toStrictEqual([
        ['post'],
        ['post', 'post'],
        ['post', 'post'],
        ['post', 'post'],
      ])
    })
  })

  test('shows members only their own groups and denies forged writes', async () => {
    const { request } = fixture('member@example.test')
    const listing = await request(listPath)
    const html = await listing.text()
    const mutation = await request(RENAME_GROUP_PATH, post({ groupId: 'local', name: 'Forgery' }))

    expect([listing.status, mutation.status]).toStrictEqual([HTTP_OK, HTTP_FORBIDDEN])
    expect(html).toContain('Operations')
    expect(html).not.toContain('Unassigned')
    expect(html).not.toMatch(/<form\b/u)
  })

  test('creates, renames and clears group descriptions through authoritative Core commands', async () => {
    const { request, sqlite } = fixture()
    const created = await request(CREATE_GROUP_PATH, post({ name: '  New group  ' }))
    const renamed = await request(RENAME_GROUP_PATH, post({ groupId: 'local', name: 'Updated operations' }))
    const described = await request(DESCRIBE_GROUP_PATH, post({ groupId: 'local', description: '  Edit  ' }))
    const description = descriptionOf(sqlite, 'local')
    const cleared = await request(DESCRIBE_GROUP_PATH, post({ groupId: 'local', description: '   ' }))
    const listing = await request(listPath)
    const html = await listing.text()
    const statuses = [created, renamed, described, cleared].map((response) => response.status)

    expect(statuses).toStrictEqual([HTTP_SEE_OTHER, HTTP_SEE_OTHER, HTTP_SEE_OTHER, HTTP_SEE_OTHER])
    expect({
      redirect: created.headers.get('location'),
      description,
      updated: html.includes('Updated operations'),
      created: html.includes('New group'),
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

    expect(response.status).toBe(HTTP_OK)
    await expect(response.text()).resolves.toContain(`href="${listPath}">Alpha</a>`)
  })
})

describe('native group access settings', () => {
  test('lists available workspace members, adds one and removes them again', async () => {
    expect.hasAssertions()

    const { request, groups, sqlite } = fixture()
    await inspectPage(GroupsPage, groups, (root) => {
      const groupId = Locator.and(Locator.attr('name', 'groupId'), Locator.attr('value', 'local'))
      const form = Locator.all(root, formAt(ADD_MEMBER_PATH)).find((item) => Locator.query(item, groupId))
      assert.isDefined(form)
      const select = Locator.get(form, Locator.and(Locator.tag('select'), Locator.attr('name', 'userId')))

      expect(Locator.all(select, Locator.tag('option')).map((option) => HtmlLocator.value(option))).toStrictEqual([
        '',
        'u1',
      ])
    })
    const input = { groupId: 'local', userId: 'u1' }
    const added = await request(ADD_MEMBER_PATH, post(input))
    await inspectPage(GroupsPage, groups, (root) => {
      const removedMember = Locator.inside(formAt(REMOVE_MEMBER_PATH), Locator.attr('value', 'u1'))

      expect(Locator.get(root, removedMember)).toBeDefined()
    })
    const denied = await request(REMOVE_MEMBER_PATH, post(input, 'https://other.example'))
    const removed = await request(REMOVE_MEMBER_PATH, post(input))
    const remaining = sqlite
      .prepare("SELECT user_id FROM user_group_members WHERE group_id = 'local' ORDER BY user_id")
      .all()

    expect([added.status, denied.status, removed.status]).toStrictEqual([
      HTTP_SEE_OTHER,
      HTTP_FORBIDDEN,
      HTTP_SEE_OTHER,
    ])
    expect(remaining.map(({ user_id }) => user_id)).toStrictEqual(['member'])
  })

  test('sets, updates and removes a project grant, rejecting a foreign workspace project', async () => {
    expect.hasAssertions()

    const { request, groups, sqlite } = fixture()
    const input = { groupId: 'local', projectId: 'p1' }
    const set = await request(SET_GRANT_PATH, post({ ...input, role: 'viewer' }))
    const update = await request(SET_GRANT_PATH, post({ ...input, role: 'member' }))
    await inspectPage(GroupsPage, groups, (root) => {
      const project = Locator.inside(formAt(REMOVE_GRANT_PATH), Locator.attr('name', 'projectId'))

      expect(HtmlLocator.value(Locator.get(root, project))).toBe('p1')
    })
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
    expect(before.map(({ project_id, role }) => [project_id, role])).toStrictEqual([['p1', 'member']])
    expect(after).toStrictEqual([])
  })
})

describe('native workspace members overview', () => {
  afterAll(dispose)

  test('shows workspace roles and group access with ordinary links for an admin', async () => {
    expect.hasAssertions()

    const { request, groups } = fixture()
    const membersUrl = groupsUrl('alpha', 'members')
    const response = await request(membersUrl)

    expect({ status: response.status, referrer: response.headers.get('referrer-policy') }).toStrictEqual({
      status: HTTP_OK,
      referrer: 'no-referrer',
    })

    const html = await response.text()

    expect(html).toContain('Workspace members')
    expect(html).toContain('Groups: Operations')
    expect(html).toContain('All projects')

    const membersLink = HtmlLocator.role('link', { name: 'Members' })
    await inspectPage(GroupsPage, groups, (root) => {
      expect(Locator.get(root, membersLink).attrs?.href).toBe(membersUrl)
    })
    await inspectPage(MembersPage, groups, (root) => {
      expect(Locator.get(root, membersLink).attrs).toMatchObject({ href: membersUrl, 'aria-current': 'page' })

      const rows = Locator.all(root, HtmlLocator.role('listitem')).map((row) => Locator.textOf(row))

      expect(rows).toStrictEqual(
        expect.arrayContaining([
          expect.stringMatching(/member@example.test.*Groups: Operations/u),
          expect.stringMatching(/owner@example.test.*All projects/u),
        ]),
      )
    })
  })

  test('does not disclose the roster to members and rejects invalid view names', async () => {
    const { request } = fixture('member@example.test')
    const response = await request(groupsUrl('alpha', 'members'))
    const html = await response.text()
    const invalid = await request(`${listPath}&view=invalid`)

    expect(response.status).toBe(HTTP_OK)
    expect(html).toMatch(/<h1\b[^>]*>Groups<\/h1>/u)
    expect(html).not.toContain('owner@example.test')
    expect(invalid.status).toBe(HTTP_BAD_REQUEST)
  })
})
