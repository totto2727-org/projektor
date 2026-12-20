import { afterAll, afterEach, assert, describe, expect, test } from '@effect/vitest'
import { Context, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'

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

const htmlFor = async (response: Response): Promise<string> => {
  expect(response.status).toBe(HTTP_OK)

  return response.text()
}
const wikiLinks = (html: string): { href: string; title: string }[] => {
  const navigation = /<nav[^>]* aria-label="Wiki pages">(?<body>[\s\S]*?)<\/nav>/u.exec(html)?.groups?.body
  assert(Predicate.isString(navigation))
  return [...navigation.matchAll(/<li[^>]*><a href="(?<href>[^"]+)"[^>]*>(?<title>[^<]+)<\/a>/gu)].map(({ groups }) => {
    assert(groups)
    return { href: groups.href.replaceAll('&amp;', '&'), title: groups.title }
  })
}
const resultTitles = (html: string): string[] => wikiLinks(html).map(({ title }) => title)
const clearLink = (html: string): string => {
  const href = /<a href="(?<href>[^"]+)">Clear search and filters<\/a>/u.exec(html)?.groups?.href
  assert(Predicate.isString(href))
  return href.replaceAll('&amp;', '&')
}

describe('native Wiki search and filters with real Core storage', () => {
  afterEach(() => {
    databases.splice(0).forEach((database) => {
      database.close()
    })
  })

  afterAll(app.dispose)

  test('shows only scoped matching pages and reflects all parameters in the native GET form', async () => {
    const request = fixture()
    const tree = await htmlFor(await request(scoped))

    expect(tree).toMatch(/<select[^>]* name="type">[^]*<option value="reference"/u)
    expect(tree).not.toContain('<option value="private-type"')

    const filtered = await htmlFor(await request(`${scoped}&q=&type=reference&status=current&tags=missing%2C+ops`))

    expect(resultTitles(filtered).toSorted()).toStrictEqual(['Allowed guide', 'Quiet guide'])

    const expectedFormMarkup = [
      /<form[^>]* action="\/wiki" method="get">/u,
      /<input type="hidden" name="workspace" value="team">/u,
      /<input type="hidden" name="projectId" value="allowed">/u,
      /<input[^>]* name="q"[^>]* value>/u,
      /<option value="reference" selected>/u,
      /<option value="current" selected>/u,
      /<input[^>]* name="tags"[^>]* value="missing, ops">/u,
      /reference · current · ops<\/p>/u,
    ]

    expect(expectedFormMarkup.filter((fragment) => !fragment.test(filtered))).toStrictEqual([])
  })

  test('combines FTS with filters and retains the effective project scope on navigation and clear', async () => {
    const request = fixture()
    const list = await htmlFor(await request(`${scoped}&type=reference&status=current&tags=ops&q=Quick`))

    expect(resultTitles(list)).toStrictEqual(['Allowed guide'])

    const href = wikiLinks(list)[0]?.href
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

    const opened = await htmlFor(await request(href))
    const clear = clearLink(opened)
    const cleared = await htmlFor(await request(clear))

    expect({
      opened: opened.includes('<h1>Allowed guide</h1>'),
      current: opened.includes('aria-current="page">Allowed guide</a>'),
      clear,
      cleared: cleared.includes('<h1>Allowed guide</h1>'),
      queryReset: /<input[^>]* name="q"[^>]* value>/u.test(cleared),
    }).toStrictEqual({
      opened: true,
      current: true,
      clear: '/wiki/allowed-guide?workspace=team&projectId=allowed',
      cleared: true,
      queryReset: true,
    })
  })

  test('preserves workspace-wide view, excludes unauthorized results and reports no matches', async () => {
    const request = fixture()
    const list = await htmlFor(await request(`${workspace}&type=reference&status=current&tags=ops&q=Quick`))

    expect(resultTitles(list).toSorted()).toStrictEqual(['Allowed guide', 'Alternate guide'])
    expect(list).toContain('<input type="hidden" name="scope" value="workspace">')
    expect(clearLink(list)).toBe(workspace)

    const missing = await htmlFor(await request(`${workspace}&type=absent&q=Quick`))

    expect(missing).toContain('<p>No matching pages</p>')
    expect(missing).toContain('<option value="absent" selected>')
  })

  test('lets Core reject unsupported lifecycle status', async () => {
    const request = fixture()
    const result = await request(`${scoped}&status=not-a-status`)

    expect(result.status).toBe(HTTP_BAD_REQUEST)
    await expect(result.text()).resolves.toContain('Invalid wiki filters.')
  })
})
