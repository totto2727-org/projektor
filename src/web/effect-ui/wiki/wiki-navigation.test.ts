// @vitest-environment jsdom

import { Context, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { afterAll, afterEach, assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { wikiRoutes } from './wiki-routes.ts'

const origin = 'https://wiki.test'
const scoped = '/wiki?workspace=team&projectId=allowed'
const workspace = '/wiki?workspace=team&scope=workspace'
const template = '<!doctype html><html><head></head><body><!--app-html--></body></html>'
const app = HttpRouter.toWebHandler(
  wikiRoutes((page) => HtmlServer.document(template, page)),
  { disableLogger: true },
)
const databases: ReturnType<typeof createTestDatabase>[] = []

const fixture = (): ((path: string) => Promise<Response>) => {
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('workspace','Team','team',1);
    INSERT INTO users (id,email,name,created_at) VALUES ('user','alice@example.test','Alice',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace','user','member',1);
    INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
      ('allowed','workspace','Allowed','ALLOW','allowed',1,1),
      ('alternate','workspace','Alternate','ALT','alternate',1,1),
      ('hidden','workspace','Hidden','HIDE','hidden',1,1);
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('group','workspace','Team',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('group','user','user',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('group','allowed','viewer'),('group','alternate','viewer');
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,project_id,created_by_id,updated_by_id,created_at,updated_at,type,status,tags) VALUES
      ('workspace-page','workspace','workspace-guide','Workspace guide','Quick start',NULL,'user','user',1,1,'runbook','current','["ops"]'),
      ('allowed-page','workspace','allowed-guide','Allowed guide','Quick start','allowed','user','user',1,1,'reference','current','["ops","design"]'),
      ('alternate-page','workspace','alternate-guide','Alternate guide','Quick start','alternate','user','user',1,1,'reference','current','["ops"]'),
      ('draft-page','workspace','draft-guide','Draft guide','Quick start','allowed','user','user',1,1,'reference','draft','["ops"]'),
      ('quiet-page','workspace','quiet-guide','Quiet guide','Long manual','allowed','user','user',1,1,'reference','current','["ops"]'),
      ('hidden-page','workspace','hidden-guide','Hidden guide','Quick start','hidden','user','user',1,1,'reference','current','["ops"]'),
      ('hidden-type','workspace','private-type','Private type','Quick start','hidden','user','user',1,1,'private-type','current','["ops"]');
    CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED,workspace_id UNINDEXED,title,content,tags);
    INSERT INTO wiki_fts (page_id,workspace_id,title,content,tags) SELECT id,workspace_id,title,content,tags FROM wiki_pages;
  `)
  const env = testEnvironment(database.db, 'alice@example.test')
  return async (path: string): Promise<Response> => {
    const request = new Request(new URL(path, origin))
    const services = await runTestEffect(makeRequestServices(request, env))
    return app.handler(request, Context.make(RequestServices, services))
  }
}

const documentFor = async (response: Response): Promise<Document> => {
  expect(response.status).toBe(HTTP_OK)
  return new DOMParser().parseFromString(await response.text(), 'text/html')
}
const resultTitles = (page: Document): string[] =>
  [...page.querySelectorAll('nav li a')].map(({ textContent }) => textContent)
const filterForm = (page: Document): HTMLFormElement => {
  const form = page.querySelector('nav form')
  assert(form instanceof HTMLFormElement)
  return form
}
const useGetForm = (form: HTMLFormElement): string => {
  const parameters = new URLSearchParams()
  new FormData(form).forEach((value, name) => {
    assert(Predicate.isString(value))
    parameters.append(name, value)
  })
  const url = new URL(form.action)
  url.search = parameters.toString()
  return `${url.pathname}${url.search}`
}
const clearLink = (page: Document): string => {
  const clear = [...page.querySelectorAll('nav a')].find(
    ({ textContent }) => textContent === 'Clear search and filters',
  )
  assert(clear instanceof HTMLAnchorElement)
  return clear.getAttribute('href') ?? ''
}

describe('native Wiki search and filters with real Core storage', () => {
  afterEach(() => {
    databases.splice(0).forEach((database) => {
      database.close()
    })
  })

  afterAll(app.dispose)

  test('submits project filters without JS and shows only scoped matching pages', async () => {
    const request = fixture()
    const tree = await documentFor(await request(scoped))
    const form = filterForm(tree)
    const type = form.querySelector('select[name="type"]')
    const status = form.querySelector('select[name="status"]')
    const tags = form.querySelector('input[name="tags"]')
    assert(type instanceof HTMLSelectElement)
    assert(status instanceof HTMLSelectElement)
    assert(tags instanceof HTMLInputElement)
    expect([...type.options].map(({ value }) => value)).toContain('reference')
    expect([...type.options].map(({ value }) => value)).not.toContain('private-type')
    type.value = 'reference'
    status.value = 'current'
    tags.value = 'missing, ops'
    const filtered = await documentFor(await request(useGetForm(form)))
    const values = new FormData(filterForm(filtered))
    expect(resultTitles(filtered).toSorted()).toStrictEqual(['Allowed guide', 'Quiet guide'])
    expect(Object.fromEntries(values)).toStrictEqual({
      workspace: 'team',
      projectId: 'allowed',
      q: '',
      type: 'reference',
      status: 'current',
      tags: 'missing, ops',
    })
    expect(filtered.querySelector('nav li p')?.textContent).toContain('reference · current · ops')
  })

  test('combines FTS with filters and retains the effective project scope on navigation and clear', async () => {
    const request = fixture()
    const list = await documentFor(await request(`${scoped}&type=reference&status=current&tags=ops&q=Quick`))
    expect(resultTitles(list)).toStrictEqual(['Allowed guide'])
    const anchor = list.querySelector('nav li a')
    assert(anchor instanceof HTMLAnchorElement)
    const href = anchor.getAttribute('href')
    assert(Predicate.isString(href))
    const target = new URL(href, origin)
    expect(target.pathname).toBe('/wiki/allowed-guide')
    expect(Object.fromEntries(target.searchParams)).toStrictEqual({
      workspace: 'team',
      projectId: 'allowed',
      q: 'Quick',
      type: 'reference',
      status: 'current',
      tags: 'ops',
    })
    const opened = await documentFor(await request(href))
    const clear = clearLink(opened)
    expect({
      heading: opened.querySelector('main h1')?.textContent,
      current: opened.querySelector('nav li a')?.getAttribute('aria-current'),
      clear,
    }).toStrictEqual({
      heading: 'Allowed guide',
      current: 'page',
      clear: '/wiki/allowed-guide?workspace=team&projectId=allowed',
    })
    const cleared = await documentFor(await request(clear))
    expect({
      heading: cleared.querySelector('main h1')?.textContent,
      query: new FormData(filterForm(cleared)).get('q'),
    }).toStrictEqual({ heading: 'Allowed guide', query: '' })
  })

  test('preserves workspace-wide view, excludes unauthorized results and reports no matches', async () => {
    const request = fixture()
    const list = await documentFor(await request(`${workspace}&type=reference&status=current&tags=ops&q=Quick`))
    expect(resultTitles(list).toSorted()).toStrictEqual(['Allowed guide', 'Alternate guide'])
    expect(new FormData(filterForm(list)).get('scope')).toBe('workspace')
    expect(clearLink(list)).toBe(workspace)
    const missing = await documentFor(await request(`${workspace}&type=absent&q=Quick`))
    expect(missing.querySelector('nav')?.textContent).toContain('No matching pages')
    expect(new FormData(filterForm(missing)).get('type')).toBe('absent')
  })

  test('lets Core reject unsupported lifecycle status', async () => {
    const request = fixture()
    const result = await request(`${scoped}&status=not-a-status`)
    expect(result.status).toBe(HTTP_BAD_REQUEST)
    await expect(result.text()).resolves.toContain('Invalid wiki filters.')
  })
})
