// @vitest-environment jsdom

import { Context, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Exercise the official native SSR document renderer.
import { HtmlServer } from 'effect/ui/html'
import { afterAll, afterEach, assert, describe, expect, test } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'

import { wikiRoutes } from './wiki-routes.ts'

const ORIGIN = 'https://app.test'
const TEMPLATE = '<!doctype html><html><head></head><body><!--app-html--></body></html>'
const WIKI_MARKDOWN = [
  '---',
  'metadata: omit from reading view',
  '---',
  '## **Hello**',
  '## Hello',
  '### 日本語',
  '',
  '[[Child|Read the child]] [[Missing page]] [[Hidden]] `[[Child]]`',
  '',
  '| Option | Value |',
  '| --- | --- |',
  '| Draft | Yes |',
  '',
  '```ts',
  'const answer = 42',
  '```',
  '',
  '$x^2$',
  '',
  '<script>alert(1)</script><img src="/image" onerror="alert(1)">',
].join('\n')
const { dispose, handler } = HttpRouter.toWebHandler(
  wikiRoutes((page) => HtmlServer.document(TEMPLATE, page)),
  { disableLogger: true },
)
const databases: ReturnType<typeof createTestDatabase>[] = []
const fixture = (
  email = 'alice@example.test',
): {
  db: ReturnType<typeof createTestDatabase>
  request: (path: string, init?: RequestInit) => Promise<Response>
} => {
  const db = createTestDatabase()
  databases.push(db)
  db.sqlite.exec(`
    INSERT INTO workspaces (id,name,slug,created_at) VALUES ('workspace','Team','team',1);
    INSERT INTO users (id,email,name,created_at) VALUES ('user','alice@example.test','Alice',1);
    INSERT INTO users (id,email,name,created_at) VALUES ('other-user','other@example.test','Other',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace','user','member',1);
    INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
      ('hidden','workspace','Hidden','HIDE','hidden',1,1);
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags) VALUES
      ('page','workspace','guide','Guide','## Hello\n\n**Server** <script>alert(1)</script>','user','user',1,1,'[]');
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,parent_id,created_by_id,updated_by_id,created_at,updated_at,tags) VALUES
      ('child','workspace','child','Child','Child body','page','user','user',1,1,'[]');
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,project_id,created_by_id,updated_by_id,created_at,updated_at,tags) VALUES
      ('hidden-page','workspace','hidden-guide','Hidden','Sensitive','hidden','user','user',1,1,'[]');
    INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at) VALUES ('rev','page','Initial','user',1);
    INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at) VALUES ('child-rev','child','Private child revision','user',1);
    INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at) VALUES ('hidden-rev','hidden-page','Hidden revision','user',1);
    INSERT INTO wiki_drafts (id,workspace_id,user_id,page_id,title,content,base_revision_id,updated_at) VALUES
      ('draft','workspace','user','page','My draft','Draft **content**','rev',2),
      ('other-draft','workspace','other-user','page','Private','Secret other draft','rev',2);
    CREATE VIRTUAL TABLE wiki_fts USING fts5(page_id UNINDEXED,workspace_id UNINDEXED,title,content,tags);
    INSERT INTO wiki_fts (page_id,workspace_id,title,content,tags) SELECT id,workspace_id,title,content,tags FROM wiki_pages;
  `)
  const env = testEnvironment(db.db, email)
  const request = async (path: string, init?: RequestInit): Promise<Response> => {
    const incoming = new Request(`${ORIGIN}${path}`, init)
    const services = await runTestEffect(makeRequestServices(incoming, env))
    return handler(incoming, Context.make(RequestServices, services))
  }
  return { db, request }
}

const page = async (response: Response): Promise<Document> =>
  new DOMParser().parseFromString(await response.text(), 'text/html')

const postForm = (body: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: { origin: ORIGIN },
  body: new URLSearchParams(body),
})

const revisionFields = (document: Document): { baseRevisionId: string; expectedDraftRevision: string } => {
  const base = document.querySelector<HTMLInputElement>('input[name="baseRevisionId"]')
  const draft = document.querySelector<HTMLInputElement>('input[name="expectedDraftRevision"]')
  assert(base)
  assert(draft)
  return { baseRevisionId: base.value, expectedDraftRevision: draft.value }
}

const closeDatabases = (): void => {
  databases.splice(0).forEach((database) => {
    database.close()
  })
}

describe('native wiki router', () => {
  afterEach(closeDatabases)

  test('renders authorized wiki Markdown and navigation without scripts', async () => {
    const { request } = fixture()
    const response = await request('/wiki/guide?workspace=team&scope=workspace')
    const document = await page(response)
    expect(response.status).toBe(200)
    expect(document.querySelector('main h1')?.textContent).toBe('Guide')
    expect(document.querySelector('main strong')?.textContent).toBe('Server')
    expect(document.querySelector('main script')).toBeNull()
    expect(document.querySelector('nav a')?.getAttribute('href')).toContain('/wiki/guide?workspace=team')
  })

  test('searches within the selected workspace with a native GET form', async () => {
    const { request } = fixture()
    const document = await page(await request('/wiki?workspace=team&scope=workspace&q=Guide'))
    expect({
      method: document.querySelector('nav form')?.getAttribute('method'),
      workspace: document.querySelector<HTMLInputElement>('nav input[name="workspace"]')?.value,
      result: document.querySelector('nav li a')?.textContent,
    }).toStrictEqual({ method: 'get', workspace: 'team', result: 'Guide' })
  })

  test('preserves the page tree hierarchy and marks the current page', async () => {
    const { request } = fixture()
    const document = await page(await request('/wiki/child?workspace=team&scope=workspace'))
    const nested = document.querySelector('nav > ul > li > ul > li > a')
    expect({ title: nested?.textContent, current: nested?.getAttribute('aria-current') }).toStrictEqual({
      title: 'Child',
      current: 'page',
    })
  })

  test('saves a private draft without publishing and rejects a stale discard', async () => {
    const { request } = fixture()
    const scope = '?workspace=team&scope=workspace'
    const published = `/wiki/draft-test${scope}`
    const edit = `/wiki/draft-test/edit${scope}`
    const created = await request(
      `/wiki/new${scope}`,
      postForm({ title: 'Draft test', slug: 'draft-test', content: 'Published body' }),
    )
    assert(created.status === 303)
    const editor = await page(await request(edit))
    const revision = revisionFields(editor)
    const saved = await request(
      edit,
      postForm({ ...revision, title: 'My draft', content: 'Private text', intent: 'save-draft' }),
    )
    const stale = await request(edit, postForm({ ...revision, intent: 'discard-draft' }))
    const reopened = await page(await request(edit))
    const current = await page(await request(published))
    expect({
      save: saved.headers.get('location'),
      discard: stale.status,
      edit: reopened.querySelector('textarea')?.value,
      published: current.querySelector('main p')?.textContent,
    }).toStrictEqual({ save: edit, discard: 409, edit: 'Private text', published: 'Published body' })

    const discarded = await request(edit, postForm({ ...revisionFields(reopened), intent: 'discard-draft' }))
    const restored = await page(await request(edit))
    expect({ status: discarded.status, content: restored.querySelector('textarea')?.value }).toStrictEqual({
      status: 303,
      content: 'Published body',
    })
  })
})

describe('wiki Markdown SSR', () => {
  afterEach(closeDatabases)

  test('renders scoped Wiki links and tables, highlights code and typesets math without scripts', async () => {
    const { db, request } = fixture()
    db.sqlite.prepare("UPDATE wiki_pages SET content = ? WHERE id = 'page'").run(WIKI_MARKDOWN)
    const response = await request('/wiki/guide?workspace=team&scope=workspace')
    const document = await page(response)
    expect(response.status).toBe(200)
    const body = document.querySelector('main .markdown-content')
    assert(body)
    expect(body.textContent).not.toContain('metadata: omit')
    expect({
      child: body.querySelector('a[href="/wiki/child?workspace=team&scope=workspace"]')?.textContent,
      missing: body.querySelector('.wiki-link-broken a')?.getAttribute('href'),
      hidden: Boolean(body.querySelector('a[href*="hidden-guide"]')),
      literal: body.querySelector('p > code')?.textContent,
      table: body.querySelector('table tbody td')?.textContent,
      highlight: Boolean(body.querySelector('pre.shiki span[style*="--shiki-dark"]')),
      math: Boolean(body.querySelector('.katex')),
      unsafe: Boolean(body.querySelector('script, [onerror]')),
    }).toStrictEqual({
      child: 'Read the child',
      missing: '/wiki?createTitle=Missing+page&workspace=team&scope=workspace',
      hidden: false,
      literal: '[[Child]]',
      table: 'Draft',
      highlight: true,
      math: true,
      unsafe: false,
    })
    expect(document.body.textContent).not.toContain('Draft **content**')
  })

  test('links the native table of contents to distinct and international heading anchors', async () => {
    const { db, request } = fixture()
    db.sqlite.prepare("UPDATE wiki_pages SET content = ? WHERE id = 'page'").run(WIKI_MARKDOWN)
    const document = await page(await request('/wiki/guide?workspace=team&scope=workspace'))
    const links = [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Table of contents"] a')]
    const headings = [...document.querySelectorAll('.markdown-content :is(h2, h3)[id]')]
    const labels = ['Hello', 'Hello', '日本語']
    expect(links.map((link) => link.textContent)).toStrictEqual(labels)
    const ids = links.map(({ hash }) => decodeURIComponent(hash.slice(1)))
    expect(new Set(ids).size).toBe(links.length)
    expect(ids.map((id) => headings.find((heading) => heading.id === id)?.textContent)).toStrictEqual(labels)
  })

  test('retains the selected project in resolved and unresolved Wiki links', async () => {
    const { db, request } = fixture()
    db.sqlite.exec(`
      UPDATE workspace_members SET role = 'admin' WHERE workspace_id = 'workspace';
      UPDATE wiki_pages SET project_id = 'hidden' WHERE id IN ('page', 'child');
    `)
    db.sqlite.prepare("UPDATE wiki_pages SET content = ? WHERE id = 'page'").run('[[Child]] [[Missing page]]')
    const response = await request('/wiki/guide?workspace=team&projectId=hidden')
    const document = await page(response)
    expect(response.status).toBe(200)
    const links = [...document.querySelectorAll('.markdown-content a')].map((link) => link.getAttribute('href'))
    expect(links).toStrictEqual([
      '/wiki/child?workspace=team&projectId=hidden',
      '/wiki?createTitle=Missing+page&workspace=team&projectId=hidden',
    ])
    const missing = links.at(-1)
    assert(Predicate.isString(missing))
    const create = await page(await request(missing))
    expect({
      action: create.querySelector('main form')?.getAttribute('action'),
      title: create.querySelector<HTMLInputElement>('main input[name="title"]')?.value,
      slug: create.querySelector<HTMLInputElement>('main input[name="slug"]')?.value,
    }).toStrictEqual({
      action: '/wiki/new?workspace=team&projectId=hidden',
      title: 'Missing page',
      slug: 'missing-page',
    })
  })

  test('keeps the anonymous public-viewer identity outside the private wiki', async () => {
    const { request } = fixture('public-viewer@projektor.local')
    const scope = '?workspace=team&scope=workspace'
    const responses = await Promise.all([
      request(`/wiki/guide${scope}`),
      request(`/wiki/guide/edit${scope}`),
      request(`/wiki/guide/preview${scope}`),
    ])
    expect(responses.map((response) => response.status)).toStrictEqual([403, 403, 403])
  })
})

describe('wiki history and mutations', () => {
  afterEach(closeDatabases)

  afterAll(dispose)

  test('lists revisions and shows the authorized revision diff', async () => {
    const { request } = fixture()
    const document = await page(await request('/wiki/guide?workspace=team&scope=workspace'))
    const history = document.querySelector('main section ol a')
    expect(history?.getAttribute('href')).toContain('/wiki/guide/revisions/rev?workspace=team')
    const response = await request('/wiki/guide/revisions/rev?workspace=team&scope=workspace')
    const diff = await page(response)
    expect(response.status).toBe(200)
    expect(diff.querySelector('pre')?.textContent).toContain('-Initial')
  })

  test('rejects another page revision and missing revisions', async () => {
    const { request } = fixture()
    const wrongPage = await request('/wiki/guide/revisions/child-rev?workspace=team&scope=workspace')
    const missing = await request('/wiki/guide/revisions/missing?workspace=team&scope=workspace')
    expect([wrongPage.status, missing.status]).toStrictEqual([404, 404])
  })

  test('does not expose hidden project revisions or drafts', async () => {
    const { request } = fixture()
    const revision = await request('/wiki/hidden-guide/revisions/hidden-rev?workspace=team&scope=workspace')
    const draft = await request('/wiki/hidden-guide/preview?workspace=team&scope=workspace')
    expect([revision.status, draft.status]).toStrictEqual([404, 404])
  })

  test('previews only the current user saved draft', async () => {
    const { db, request } = fixture()
    db.sqlite
      .prepare("UPDATE wiki_drafts SET content = ? WHERE id = 'draft'")
      .run('Draft **content** with [[Child]] and $x^2$.\n\n<img src="/image" onerror="alert(1)">')
    const response = await request('/wiki/guide/preview?workspace=team&scope=workspace')
    const document = await page(response)
    expect({
      status: response.status,
      title: document.querySelector('h1')?.textContent,
      content: document.querySelector('main strong')?.textContent,
    }).toStrictEqual({
      status: 200,
      title: 'My draft',
      content: 'content',
    })
    const body = document.querySelector('main .markdown-content')
    assert(body)
    expect({
      link: body.querySelector('a')?.getAttribute('href'),
      math: Boolean(body.querySelector('.katex')),
      unsafe: Boolean(body.querySelector('[onerror]')),
    }).toStrictEqual({ link: '/wiki/child?workspace=team&scope=workspace', math: true, unsafe: false })
    expect(document.body.textContent).not.toContain('Secret other draft')
    const missing = await request('/wiki/child/preview?workspace=team&scope=workspace')
    expect(missing.status).toBe(404)
  })

  test('serves a native create form and rejects cross-origin writes', async () => {
    const { request } = fixture()
    const path = '/wiki/new?workspace=team&scope=workspace'
    const createPage = await page(await request(path))
    expect(createPage.querySelector('main form')?.getAttribute('method')).toBe('post')
    expect(createPage.querySelector('input[name="slug"]')).not.toBeNull()
    const form = new URLSearchParams({ title: 'New page', slug: 'new-page', content: 'Hello' })
    const rejected = await request(path, { method: 'POST', headers: { origin: 'https://evil.test' }, body: form })
    expect(rejected.status).toBe(403)
  })

  test('creates and publishes and rejects a stale publication', async () => {
    const { request } = fixture()
    const path = '/wiki/new?workspace=team&scope=workspace'
    const form = new URLSearchParams({ title: 'New page', slug: 'new-page', content: 'Hello' })
    const created = await request(path, { method: 'POST', headers: { origin: ORIGIN }, body: form })
    expect(created.status).toBe(303)
    const edit = await page(await request('/wiki/new-page/edit?workspace=team&scope=workspace'))
    expect(edit.querySelector('textarea')?.textContent).toBe('Hello')
    const revision = revisionFields(edit)
    const editPath = '/wiki/new-page/edit?workspace=team&scope=workspace'
    const updated = await request(
      editPath,
      postForm({ ...revision, title: 'New page', content: 'Updated', intent: 'publish' }),
    )
    expect(updated.status).toBe(303)
    const stale = await request(
      editPath,
      postForm({ ...revision, title: 'New page', content: 'Stale', intent: 'publish' }),
    )
    const recovery = await page(stale)
    expect({
      status: stale.status,
      text: recovery.querySelector('textarea')?.textContent,
      forms: recovery.querySelectorAll('form').length,
    }).toStrictEqual({ status: 409, text: 'Stale', forms: 0 })
    const published = await page(await request('/wiki/new-page?workspace=team&scope=workspace'))
    expect(published.querySelector('main')?.textContent).toContain('Updated')
  })
})
