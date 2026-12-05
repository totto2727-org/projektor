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

const formAction = (document: Document, label: string): string => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('main button[type="submit"]')].find(
    (candidate) => candidate.textContent === label,
  )
  const action = button?.form?.getAttribute('action')
  assert(Predicate.isString(action))
  expect(button?.form?.method).toBe('post')
  return action
}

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

const statusOf = async (response: Promise<Response>): Promise<number> => {
  const result = await response
  return result.status
}

const mainHeading = async (response: Promise<Response>): Promise<string | null | undefined> => {
  const article = await page(await response)
  return article.querySelector('main h1')?.textContent
}

describe('wiki verification and mutation authorization', () => {
  afterEach(closeDatabases)

  test('verifies as the current user and renders updated freshness after the redirect', async () => {
    const { db, request } = fixture()
    const path = '/wiki/guide?workspace=team&scope=workspace'
    db.sqlite.exec(
      "UPDATE wiki_pages SET verify_interval = 14, content = '---\nverify_interval: 14\n---\n## Hello' WHERE id = 'page'",
    )
    const article = await page(await request(path))
    expect(article.querySelector('main')?.textContent).toContain('Verification: Unverified')
    expect(article.querySelector('main summary')?.textContent).not.toBe('Move to trash…')
    const verified = await request(formAction(article, 'Verify page'), postForm({ verifiedBy: 'other@example.test' }))
    const current = await page(await request(path))
    const saved = db.sqlite.prepare("SELECT verified_by, verified_at, content FROM wiki_pages WHERE id = 'page'").get()
    expect({ status: verified.status, location: verified.headers.get('location') }).toStrictEqual({
      status: 303,
      location: path,
    })
    expect({
      body: current.querySelector('.markdown-content h2')?.textContent,
      freshness: current.querySelector('main')?.textContent.includes('Verification: Fresh'),
      revisions: db.sqlite.prepare("SELECT id FROM wiki_revisions WHERE page_id = 'page'").all().length,
      verifiedBy: saved?.verified_by,
      hasVerificationTime: Predicate.isNumber(saved?.verified_at),
    }).toStrictEqual({
      body: 'Hello',
      freshness: true,
      revisions: 2,
      verifiedBy: 'alice@example.test',
      hasVerificationTime: true,
    })
    expect(saved?.content).toContain('alice@example.test')
  })

  test('applies the current Core project grant on each write and rechecks it before Undo', async () => {
    const { db, request } = fixture()
    const path = '/wiki/hidden-guide?workspace=team&projectId=hidden'
    db.sqlite.exec(`
      INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('team-group','workspace','Team',1);
      INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('team-group','user','user',1);
      INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('team-group','hidden','viewer');
      UPDATE wiki_pages SET verify_interval = 14, content = '---\nverify_interval: 14\n---\nHidden body' WHERE id = 'hidden-page';
    `)
    const article = await page(await request(path))
    const verify = formAction(article, 'Verify page')
    const remove = formAction(article, 'Move page to trash')
    const post = postForm({})
    expect([await statusOf(request(verify, post)), await statusOf(request(remove, post))]).toStrictEqual([403, 403])
    db.sqlite.exec("UPDATE group_project_grants SET role = 'member'")
    expect([await statusOf(request(verify, post)), await statusOf(request(remove, post))]).toStrictEqual([303, 403])
    db.sqlite.exec("UPDATE group_project_grants SET role = 'admin'")
    const deleted = await request(remove, post)
    expect(deleted.status).toBe(200)
    const undo = formAction(await page(deleted), 'Undo move to trash')
    db.sqlite.exec("UPDATE group_project_grants SET role = 'viewer'")
    expect([await statusOf(request(undo, post)), await statusOf(request(path))]).toStrictEqual([403, 404])
    db.sqlite.exec("UPDATE group_project_grants SET role = 'admin'")
    const restored = await request(undo, post)
    expect({ status: restored.status, location: restored.headers.get('location') }).toStrictEqual({
      status: 303,
      location: path,
    })
  })
})

describe('wiki trash and Undo', () => {
  afterEach(closeDatabases)

  test('confirms and moves a subtree to trash, then restores the same pages, revisions and drafts', async () => {
    const { db, request } = fixture()
    const scope = '?workspace=team&scope=workspace'
    const root = `/wiki/guide${scope}`
    const child = `/wiki/child${scope}`
    db.sqlite.exec("UPDATE workspace_members SET role = 'admin' WHERE user_id = 'user'")
    const article = await page(await request(root))
    const confirmation = article.querySelector<HTMLDetailsElement>('main details')
    expect({
      open: confirmation?.open,
      mentionsChildren: confirmation?.textContent.includes('its child pages'),
    }).toStrictEqual({
      open: false,
      mentionsChildren: true,
    })
    const removed = await request(formAction(article, 'Move page to trash'), postForm({ cascade: 'false' }))
    const receipt = await page(removed)
    const batches = db.sqlite
      .prepare('SELECT count(DISTINCT trash_batch_id) AS batches FROM wiki_pages WHERE deleted_at IS NOT NULL')
      .get()?.batches
    expect({
      status: removed.status,
      cache: removed.headers.get('cache-control'),
      batches,
      heading: receipt.querySelector('main h1')?.textContent,
      root: await statusOf(request(root)),
      child: await statusOf(request(child)),
    }).toStrictEqual({
      status: 200,
      cache: 'private, no-store',
      batches: 1,
      heading: 'Page moved to trash',
      root: 404,
      child: 404,
    })

    const restored = await request(formAction(receipt, 'Undo move to trash'), postForm({}))
    const rootArticle = await page(await request(root))
    const childArticle = await page(await request(child))
    expect({
      status: restored.status,
      location: restored.headers.get('location'),
      root: rootArticle.querySelector('.markdown-content strong')?.textContent,
      child: childArticle.querySelector('nav > ul > li > ul > li > a')?.textContent,
      revision: await statusOf(request(`/wiki/guide/revisions/rev${scope}`)),
      draft: await mainHeading(request(`/wiki/guide/preview${scope}`)),
    }).toStrictEqual({ status: 303, location: root, root: 'Server', child: 'Child', revision: 200, draft: 'My draft' })
  })

  test('preserves trash on slug collision and retains Undo until a replacement slug is changed', async () => {
    const { db, request } = fixture()
    const scope = '?workspace=team&scope=workspace'
    db.sqlite.exec("UPDATE workspace_members SET role = 'admin' WHERE user_id = 'user'")
    const article = await page(await request(`/wiki/guide${scope}`))
    const remove = formAction(article, 'Move page to trash')
    const receipt = await page(await request(remove, postForm({})))
    db.sqlite.exec(`
      INSERT INTO wiki_pages (id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags)
      VALUES ('replacement-child','workspace','child','Replacement child','New body','user','user',1,1,'[]'),
        ('replacement-root','workspace','page','Replacement root','New body','user','user',1,1,'[]');
    `)
    const conflict = await request(formAction(receipt, 'Undo move to trash'), postForm({}))
    const recovery = await page(conflict)
    const trashed = db.sqlite.prepare('SELECT id FROM wiki_pages WHERE deleted_at IS NOT NULL ORDER BY id').all()
    const stale = await request(remove, postForm({}))
    expect({
      stale: stale.status,
      undo: conflict.status,
      missing: await statusOf(request(`/wiki/guide${scope}`)),
      mentionsConflictingSlug: recovery.querySelector('main [role="alert"]')?.textContent.includes('child'),
      replacements: [
        await mainHeading(request(`/wiki/child${scope}`)),
        await mainHeading(request(`/wiki/page${scope}`)),
      ],
      trashed: trashed.map((row) => row.id),
    }).toStrictEqual({
      stale: 404,
      undo: 409,
      missing: 404,
      mentionsConflictingSlug: true,
      replacements: ['Replacement child', 'Replacement root'],
      trashed: ['child', 'page'],
    })
    db.sqlite.exec("UPDATE wiki_pages SET slug = 'replacement-child' WHERE id = 'replacement-child'")
    const retried = await request(formAction(recovery, 'Undo move to trash'), postForm({}))
    expect({ status: retried.status, location: retried.headers.get('location') }).toStrictEqual({
      status: 303,
      location: `/wiki/guide${scope}`,
    })
  })
})

describe('wiki mutation request boundary', () => {
  afterEach(closeDatabases)

  test('mutates Wiki only through an interactive, same-origin POST', async () => {
    const { db, request } = fixture()
    const { request: publicRequest } = fixture('public-viewer@projektor.local')
    const scope = '?workspace=team&scope=workspace'
    const paths = [`/wiki/page/verify${scope}`, `/wiki/page/trash${scope}`, `/wiki/page/undo${scope}`]
    db.sqlite.exec("UPDATE workspace_members SET role = 'admin' WHERE user_id = 'user'")
    const statuses = await Promise.all(
      paths.map(async (path) => {
        const noOrigin = await statusOf(request(path, { method: 'POST' }))
        const foreign = await statusOf(request(path, { method: 'POST', headers: { origin: 'https://other.test' } }))
        const crossSite = await statusOf(
          request(path, {
            method: 'POST',
            headers: { origin: ORIGIN, 'sec-fetch-site': 'cross-site' },
          }),
        )
        const get = await statusOf(request(path))
        return [noOrigin, foreign, crossSite, get, await statusOf(publicRequest(path, postForm({})))]
      }),
    )
    expect(statuses).toStrictEqual([
      [403, 403, 403, 404, 403],
      [403, 403, 403, 404, 403],
      [403, 403, 403, 404, 403],
    ])
    const unchanged = db.sqlite.prepare("SELECT deleted_at, verified_at FROM wiki_pages WHERE id = 'page'").get()
    expect(unchanged?.deleted_at).toBeNull()
    expect(unchanged?.verified_at).toBeNull()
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
