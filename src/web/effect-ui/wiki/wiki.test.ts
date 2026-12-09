import { afterAll, afterEach, assert, describe, expect, test } from '@effect/vitest'
import { Predicate } from 'effect'

import { editPreconditions, makeWikiFixture, ORIGIN, postForm, responseBody, statusOf } from './wiki-test-fixture.ts'

const { closeDatabases, dispose, fixture } = makeWikiFixture()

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

const markdown = (html: string): string => {
  const content = /<div id="projektor-wiki-markdown"[^>]*>(?<body>[\s\S]*?)<\/article>/u.exec(html)?.groups?.body
  assert(Predicate.isString(content))
  return content
}

const mainHeading = (html: string): string | undefined =>
  /<main\b[^>]*>[\s\S]*?<h1>(?<title>[^<]+)<\/h1>/u.exec(html)?.groups?.title

describe('native wiki router', () => {
  afterEach(closeDatabases)

  test('renders authorized wiki Markdown and navigation without scripts', async () => {
    const { request } = fixture()
    const response = await request('/wiki/guide?workspace=team&scope=workspace')
    const html = await response.text()

    expect(response.status).toBe(200)
    expect(mainHeading(html)).toBe('Guide')
    expect(markdown(html)).toContain('<strong>Server</strong>')
    expect(markdown(html)).not.toContain('<script')
    expect(html).toMatch(/<nav[^>]+ aria-label="Wiki pages">[\s\S]*?href="\/wiki\/guide\?workspace=team/u)
  })

  test('searches within the selected workspace with a native GET form', async () => {
    const { request } = fixture()
    const html = await responseBody(request('/wiki?workspace=team&scope=workspace&q=Guide'))

    expect(html).toContain('action="/wiki" method="get"')
    expect(html).toContain('<input type="hidden" name="workspace" value="team">')
    expect(html).toMatch(/<li><a href="\/wiki\/guide\?[^"]+">Guide<\/a>/u)
  })

  test('omits archived project pages from workspace Wiki browsing and search without hiding workspace pages', async () => {
    const { db, request } = fixture()
    db.sqlite.exec(`
      UPDATE workspace_members SET role = 'admin' WHERE workspace_id = 'workspace';
      UPDATE projects SET archived_at = 99 WHERE id = 'hidden';
      UPDATE wiki_pages SET title = 'Archived Guide' WHERE id = 'hidden-page';
      DELETE FROM wiki_fts;
      INSERT INTO wiki_fts (page_id,workspace_id,title,content,tags) SELECT id,workspace_id,title,content,tags FROM wiki_pages;
    `)
    const html = await responseBody(request('/wiki?workspace=team&scope=workspace&q=Guide'))

    expect(html).toMatch(/<li><a href="\/wiki\/guide\?[^"]+">Guide<\/a>/u)
    expect(html).not.toContain('Archived Guide')
    expect(html).not.toContain('hidden-guide')
  })

  test('preserves the page tree hierarchy and marks the current page', async () => {
    const { request } = fixture()
    const html = await responseBody(request('/wiki/child?workspace=team&scope=workspace'))

    expect(html).toMatch(/>Guide<\/a><ul[^>]*><li[^>]*><a[^>]* aria-current="page">Child<\/a>/u)
  })

  test('saves a private draft without publishing and rejects a stale discard', async () => {
    const { db, request } = fixture()
    const scope = '?workspace=team&scope=workspace'
    const published = `/wiki/draft-test${scope}`
    const edit = `/wiki/draft-test/edit${scope}`
    const created = await request(
      `/wiki/new${scope}`,
      postForm({ title: 'Draft test', slug: 'draft-test', content: 'Published body' }),
    )
    assert(created.status === 303)
    const revision = editPreconditions(db, 'draft-test')
    const saved = await request(
      edit,
      postForm({ ...revision, title: 'My draft', content: 'Private text', intent: 'save-draft' }),
    )
    const stale = await request(edit, postForm({ ...revision, intent: 'discard-draft' }))
    const reopened = await responseBody(request(edit))
    const current = await responseBody(request(published))

    expect({
      save: saved.headers.get('location'),
      discard: stale.status,
      persistsDraft: reopened.includes('>Private text</textarea>'),
    }).toStrictEqual({ save: edit, discard: 409, persistsDraft: true })
    expect(markdown(current)).toContain('<p>Published body</p>')

    const discarded = await request(edit, postForm({ ...editPreconditions(db, 'draft-test'), intent: 'discard-draft' }))
    const restored = await responseBody(request(edit))

    expect({
      status: discarded.status,
      restoredContent: restored.includes('>Published body</textarea>'),
    }).toStrictEqual({
      status: 303,
      restoredContent: true,
    })
  })
})

describe('wiki Markdown SSR', () => {
  afterEach(closeDatabases)

  test('renders scoped Wiki links and tables, highlights code and typesets math without scripts', async () => {
    const { db, request } = fixture()
    db.sqlite.prepare("UPDATE wiki_pages SET content = ? WHERE id = 'page'").run(WIKI_MARKDOWN)
    const response = await request('/wiki/guide?workspace=team&scope=workspace')
    const html = await response.text()

    expect(response.status).toBe(200)

    const content = markdown(html)

    expect(content).not.toMatch(/metadata: omit|href="[^"]*hidden-guide|<script|\sonerror=/u)

    const expectedMarkdown = [
      /href="\/wiki\/child\?workspace=team&amp;scope=workspace">Read the child<\/a>/u,
      /class="wiki-link-broken"[^>]*>[^<]*<a href="\/wiki\?createTitle=Missing\+page&amp;workspace=team&amp;scope=workspace"/u,
      /<code>\[\[Child\]\]<\/code>/u,
      /<tbody>\s*<tr>\s*<td>Draft<\/td>/u,
      /<pre[^>]* class="shiki[^>]+>[\s\S]*?<span[^>]* style="[^"]*--shiki-dark/u,
      /class="katex"/u,
    ]

    expect(expectedMarkdown.filter((fragment) => !fragment.test(content))).toStrictEqual([])
    expect(html).not.toContain('Draft **content**')
  })

  test('links the native table of contents to distinct and international heading anchors', async () => {
    const { db, request } = fixture()
    db.sqlite.prepare("UPDATE wiki_pages SET content = ? WHERE id = 'page'").run(WIKI_MARKDOWN)
    const html = await responseBody(request('/wiki/guide?workspace=team&scope=workspace'))
    const toc = /<nav aria-label="Table of contents">(?<body>[\s\S]*?)<\/nav>/u.exec(html)?.groups?.body
    assert(Predicate.isString(toc))
    const links = [...toc.matchAll(/<a href="#(?<id>[^"]+)">(?<label>[^<]+)<\/a>/gu)]

    expect(links.map(({ groups }) => groups?.label)).toStrictEqual(['Hello', 'Hello', '日本語'])

    const ids = links.map(({ groups }) => {
      assert(groups)
      return decodeURIComponent(groups.id)
    })

    expect(new Set(ids).size).toBe(links.length)

    const headings = [...markdown(html).matchAll(/<h[23] id="(?<id>[^"]+)"[^>]*>(?:<strong>)?(?<title>[^<]+)/gu)]

    expect(ids.map((id) => headings.find(({ groups }) => groups?.id === id)?.groups?.title)).toStrictEqual([
      'Hello',
      'Hello',
      '日本語',
    ])
  })

  test('retains the selected project in resolved and unresolved Wiki links', async () => {
    const { db, request } = fixture()
    db.sqlite.exec(`
      UPDATE workspace_members SET role = 'admin' WHERE workspace_id = 'workspace';
      UPDATE wiki_pages SET project_id = 'hidden' WHERE id IN ('page', 'child');
    `)
    db.sqlite.prepare("UPDATE wiki_pages SET content = ? WHERE id = 'page'").run('[[Child]] [[Missing page]]')
    const response = await request('/wiki/guide?workspace=team&projectId=hidden')
    const html = await response.text()

    expect(response.status).toBe(200)

    const links = [...markdown(html).matchAll(/<a href="(?<href>[^"]+)"/gu)].map(({ groups }) =>
      groups?.href.replaceAll('&amp;', '&'),
    )

    expect(links).toStrictEqual([
      '/wiki/child?workspace=team&projectId=hidden',
      '/wiki?createTitle=Missing+page&workspace=team&projectId=hidden',
    ])

    const missing = links.at(-1)
    assert(Predicate.isString(missing))
    const create = await responseBody(request(missing))

    expect(create).toContain('<form method="post" action="/wiki/new?workspace=team&amp;projectId=hidden">')
    expect(create).toMatch(/<input[^>]* name="title" value="Missing page"/u)
    expect(create).toMatch(/<input[^>]* name="slug" value="missing-page"/u)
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

describe('wiki verification and mutation authorization', () => {
  afterEach(closeDatabases)

  test('verifies as the current user and renders updated freshness after the redirect', async () => {
    const { db, request } = fixture()
    const path = '/wiki/guide?workspace=team&scope=workspace'
    db.sqlite.exec(
      "UPDATE wiki_pages SET verify_interval = 14, content = '---\nverify_interval: 14\n---\n## Hello' WHERE id = 'page'",
    )
    const article = await responseBody(request(path))

    expect(article).toContain('Verification: Unverified</p>')
    expect(article).not.toContain('aria-label="Move page to trash"')
    expect(article).toContain(
      '<form method="post" action="/wiki/page/verify?workspace=team&amp;scope=workspace" aria-label="Verify page">',
    )

    const verified = await request(
      '/wiki/page/verify?workspace=team&scope=workspace',
      postForm({ verifiedBy: 'other@example.test' }),
    )
    const current = await responseBody(request(path))
    const saved = db.sqlite.prepare("SELECT verified_by, verified_at, content FROM wiki_pages WHERE id = 'page'").get()

    expect({ status: verified.status, location: verified.headers.get('location') }).toStrictEqual({
      status: 303,
      location: path,
    })

    assert(Predicate.isString(saved?.content))

    expect({
      revisions: db.sqlite.prepare("SELECT id FROM wiki_revisions WHERE page_id = 'page'").all().length,
      verifiedBy: saved.verified_by,
      hasVerificationTime: Predicate.isNumber(saved.verified_at),
      namedVerifier: saved.content.includes('alice@example.test'),
      title: /<h2[^>]*>Hello<\/h2>/u.test(markdown(current)),
      freshness: current.includes('Verification: Fresh</p>'),
    }).toStrictEqual({
      revisions: 2,
      verifiedBy: 'alice@example.test',
      hasVerificationTime: true,
      namedVerifier: true,
      title: true,
      freshness: true,
    })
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
    const verify = '/wiki/hidden-page/verify?workspace=team&projectId=hidden'
    const remove = '/wiki/hidden-page/trash?workspace=team&projectId=hidden'
    const undo = '/wiki/hidden-page/undo?workspace=team&projectId=hidden'
    const post = postForm()
    const article = await responseBody(request(path))

    expect({
      verifyForm: article.includes(
        'method="post" action="/wiki/hidden-page/verify?workspace=team&amp;projectId=hidden"',
      ),
      trashForm: article.includes('method="post" action="/wiki/hidden-page/trash?workspace=team&amp;projectId=hidden"'),
      denied: [await statusOf(request(verify, post)), await statusOf(request(remove, post))],
    }).toStrictEqual({ verifyForm: true, trashForm: true, denied: [403, 403] })

    db.sqlite.exec("UPDATE group_project_grants SET role = 'member'")

    expect([await statusOf(request(verify, post)), await statusOf(request(remove, post))]).toStrictEqual([303, 403])

    db.sqlite.exec("UPDATE group_project_grants SET role = 'admin'")
    const deleted = await request(remove, post)
    const receipt = await deleted.text()

    expect({
      status: deleted.status,
      undoForm: receipt.includes('method="post" action="/wiki/hidden-page/undo?workspace=team&amp;projectId=hidden"'),
    }).toStrictEqual({ status: 200, undoForm: true })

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
    const article = await responseBody(request(root))

    expect(article).toMatch(
      /<details><summary[^>]*>Move to trash…<\/summary><p[^>]*>[^<]*its child pages[^<]*<\/p><form method="post" action="\/wiki\/page\/trash\?workspace=team&amp;scope=workspace" aria-label="Move page to trash">/u,
    )

    const removed = await request(`/wiki/page/trash${scope}`, postForm({ cascade: 'false' }))
    const receipt = await removed.text()
    const batches = db.sqlite
      .prepare('SELECT count(DISTINCT trash_batch_id) AS batches FROM wiki_pages WHERE deleted_at IS NOT NULL')
      .get()?.batches

    expect({
      status: removed.status,
      cache: removed.headers.get('cache-control'),
      batches,
      heading: mainHeading(receipt),
      undoForm: receipt.includes('method="post" action="/wiki/page/undo?workspace=team&amp;scope=workspace"'),
      root: await statusOf(request(root)),
      child: await statusOf(request(child)),
    }).toStrictEqual({
      status: 200,
      cache: 'private, no-store',
      batches: 1,
      heading: 'Page moved to trash',
      undoForm: true,
      root: 404,
      child: 404,
    })

    const restored = await request(`/wiki/page/undo${scope}`, postForm())
    const rootArticle = await responseBody(request(root))
    const childArticle = await responseBody(request(child))
    const draft = await responseBody(request(`/wiki/guide/preview${scope}`))

    expect({
      status: restored.status,
      location: restored.headers.get('location'),
      revision: await statusOf(request(`/wiki/guide/revisions/rev${scope}`)),
      draft: mainHeading(draft),
    }).toStrictEqual({ status: 303, location: root, revision: 200, draft: 'My draft' })
    expect(markdown(rootArticle)).toContain('<strong>Server</strong>')
    expect(childArticle).toMatch(/>Guide<\/a><ul[^>]*><li[^>]*><a[^>]* aria-current="page">Child<\/a>/u)
  })

  test('preserves trash on slug collision and retains Undo until a replacement slug is changed', async () => {
    const { db, request } = fixture()
    const scope = '?workspace=team&scope=workspace'
    db.sqlite.exec("UPDATE workspace_members SET role = 'admin' WHERE user_id = 'user'")
    const remove = `/wiki/page/trash${scope}`
    const undo = `/wiki/page/undo${scope}`
    const receipt = await request(remove, postForm())
    assert(receipt.status === 200)
    db.sqlite.exec(`
      INSERT INTO wiki_pages (id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags)
      VALUES ('replacement-child','workspace','child','Replacement child','New body','user','user',1,1,'[]'),
        ('replacement-root','workspace','page','Replacement root','New body','user','user',1,1,'[]');
    `)
    const conflict = await request(undo, postForm())
    const recovery = await conflict.text()
    const trashed = db.sqlite.prepare('SELECT id FROM wiki_pages WHERE deleted_at IS NOT NULL ORDER BY id').all()
    const stale = await request(remove, postForm())
    const replacementChild = await responseBody(request(`/wiki/child${scope}`))
    const replacementRoot = await responseBody(request(`/wiki/page${scope}`))

    expect({
      stale: stale.status,
      undo: conflict.status,
      retryForm: recovery.includes('method="post" action="/wiki/page/undo?workspace=team&amp;scope=workspace"'),
      missing: await statusOf(request(`/wiki/guide${scope}`)),
      replacements: [mainHeading(replacementChild), mainHeading(replacementRoot)],
      trashed: trashed.map((row) => row.id),
    }).toStrictEqual({
      stale: 404,
      undo: 409,
      retryForm: true,
      missing: 404,
      replacements: ['Replacement child', 'Replacement root'],
      trashed: ['child', 'page'],
    })
    expect(recovery).toMatch(/<p role="alert">[^<]*child[^<]*<\/p>/u)

    db.sqlite.exec("UPDATE wiki_pages SET slug = 'replacement-child' WHERE id = 'replacement-child'")
    const retried = await request(undo, postForm())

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
        return [noOrigin, foreign, crossSite, get, await statusOf(publicRequest(path, postForm()))]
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
    const html = await responseBody(request('/wiki/guide?workspace=team&scope=workspace'))

    expect(html).toMatch(
      /<section><h2>History<\/h2><ol><li[^>]*><a href="\/wiki\/guide\/revisions\/rev\?workspace=team/u,
    )

    const response = await request('/wiki/guide/revisions/rev?workspace=team&scope=workspace')

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toMatch(/<pre[^>]*>[\s\S]*?-Initial[\s\S]*?<\/pre>/u)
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
    const html = await response.text()

    expect(response.status).toBe(200)
    expect(mainHeading(html)).toBe('My draft')

    const content = markdown(html)

    expect({
      content: content.includes('<strong>content</strong>'),
      link: content.includes('href="/wiki/child?workspace=team&amp;scope=workspace"'),
      math: content.includes('class="katex"'),
      unsafe: content.includes(' onerror='),
      otherDraft: html.includes('Secret other draft'),
    }).toStrictEqual({ content: true, link: true, math: true, unsafe: false, otherDraft: false })

    const missing = await request('/wiki/child/preview?workspace=team&scope=workspace')

    expect(missing.status).toBe(404)
  })
})

describe('wiki history and mutations (continued)', () => {
  afterEach(closeDatabases)

  afterAll(dispose)

  test('serves a native create form and rejects cross-origin writes', async () => {
    const { request } = fixture()
    const path = '/wiki/new?workspace=team&scope=workspace'
    const createPage = await responseBody(request(path))

    expect(createPage).toContain('<form method="post" action="/wiki/new?workspace=team&amp;scope=workspace">')
    expect(createPage).toMatch(/<input[^>]* name="slug"/u)

    const form = new URLSearchParams({ title: 'New page', slug: 'new-page', content: 'Hello' })
    const rejected = await request(path, { method: 'POST', headers: { origin: 'https://evil.test' }, body: form })

    expect(rejected.status).toBe(403)
  })

  test('creates and publishes and rejects a stale publication', async () => {
    const { db, request } = fixture()
    const path = '/wiki/new?workspace=team&scope=workspace'
    const form = new URLSearchParams({ title: 'New page', slug: 'new-page', content: 'Hello' })
    const created = await request(path, { method: 'POST', headers: { origin: ORIGIN }, body: form })

    expect(created.status).toBe(303)

    const edit = await responseBody(request('/wiki/new-page/edit?workspace=team&scope=workspace'))

    expect(edit).toContain('>Hello</textarea>')

    const revision = editPreconditions(db, 'new-page')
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
    const recovery = await stale.text()

    expect({
      status: stale.status,
      preservesText: recovery.includes('>Stale</textarea>'),
      submits: /<form[\s>]/u.test(recovery),
    }).toStrictEqual({
      status: 409,
      preservesText: true,
      submits: false,
    })

    const published = await responseBody(request('/wiki/new-page?workspace=team&scope=workspace'))

    expect(markdown(published)).toContain('<p>Updated</p>')
  })
})
