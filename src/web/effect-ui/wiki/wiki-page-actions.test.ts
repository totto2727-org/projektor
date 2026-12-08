import { afterAll, afterEach, describe, expect, test } from '@effect/vitest'

import { editPreconditions, makeWikiFixture, postForm, responseBody, statusOf } from './wiki-test-fixture.ts'

const { closeDatabases, dispose, fixture } = makeWikiFixture()
const WORKSPACE_SCOPE = '?workspace=team&scope=workspace'
const GUIDE = `/wiki/guide${WORKSPACE_SCOPE}`
const PARENT = '10000000-0000-4000-8000-000000000001'
const DESCENDANT = '10000000-0000-4000-8000-000000000002'
const PROJECT_PARENT = '10000000-0000-4000-8000-000000000003'

const crossOrigin = (body: Record<string, string>): RequestInit => ({
  ...postForm(body),
  headers: { origin: 'https://other.test' },
})

const MOVE_GUIDE = `/wiki/page/move${WORKSPACE_SCOPE}`
const RESTORE_GUIDE = `/wiki/page/revisions/rev/restore${WORKSPACE_SCOPE}`

describe('wiki move forms', () => {
  afterEach(closeDatabases)

  test('moves a Wiki page from an old slug to another parent, then back to the root', async () => {
    const { db, request } = fixture()
    db.sqlite.exec(`
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags)
    VALUES ('${PARENT}','workspace','folder','Folder','Folder body','user','user',1,1,'[]');
    INSERT INTO wiki_redirects (id,workspace_id,old_slug,page_id,created_at) VALUES ('alias','workspace','old-guide','page',1);
  `)
    const article = await responseBody(request(`/wiki/old-guide${WORKSPACE_SCOPE}`))
    const expectedControls = [
      '<form method="post" action="/wiki/page/move?workspace=team&amp;scope=workspace" aria-label="Move page">',
      `<option value>No parent (root)</option><option value="${PARENT}">Folder</option></select>`,
      '<label for="wiki-parent">New parent page</label>',
    ]

    expect(expectedControls.filter((markup) => !article.includes(markup))).toStrictEqual([])

    const parent = db.sqlite.prepare("SELECT parent_id FROM wiki_pages WHERE id = 'page'")
    const moved = await request(MOVE_GUIDE, postForm({ parentId: PARENT }))
    const updated = await responseBody(request(GUIDE))

    expect({
      status: moved.status,
      location: moved.headers.get('location'),
      parent: parent.get()?.parent_id,
      nested: />Folder<\/a><ul[^>]*><li[^>]*><a[^>]* aria-current="page">Guide<\/a>/u.test(updated),
    }).toStrictEqual({ status: 303, location: GUIDE, parent: PARENT, nested: true })

    const rooted = await request(MOVE_GUIDE, postForm({ parentId: '' }))

    expect([rooted.status, rooted.headers.get('location')]).toStrictEqual([303, GUIDE])
    expect(parent.get()?.parent_id).toBeNull()
  })

  test('denies cross-origin, cyclic, invisible, and missing destinations without modifying the Wiki page', async () => {
    const { db, request } = fixture()
    db.sqlite.exec(`
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,parent_id,created_by_id,updated_by_id,created_at,updated_at,tags)
    VALUES ('${DESCENDANT}','workspace','descendant','Descendant','Body','page','user','user',1,1,'[]');
  `)
    const stored = db.sqlite.prepare("SELECT parent_id, version FROM wiki_pages WHERE id = 'page'")
    const before = stored.get()
    const foreign = await request(MOVE_GUIDE, crossOrigin({ parentId: '' }))
    const cycle = await request(MOVE_GUIDE, postForm({ parentId: DESCENDANT }))
    const hidden = await request(MOVE_GUIDE, postForm({ parentId: 'hidden-page' }))
    const missing = await request(MOVE_GUIDE, postForm())

    expect([foreign.status, cycle.status, hidden.status, missing.status]).toStrictEqual([403, 400, 404, 400])
    expect(stored.get()).toStrictEqual(before)
  })
})

type WikiFixture = ReturnType<typeof fixture>
const projectActions = (): WikiFixture & {
  canonical: string
  move: string
  restore: string
  stored: ReturnType<WikiFixture['db']['sqlite']['prepare']>
} => {
  const { db, request, requestAs } = fixture()
  const scope = '?workspace=team&projectId=hidden'
  const canonical = `/wiki/hidden-guide${scope}`
  db.sqlite.exec(`
    INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('team-group','workspace','Team',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('team-group','user','user',1);
    INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('team-group','hidden','member');
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,project_id,created_by_id,updated_by_id,created_at,updated_at,tags)
    VALUES ('${PROJECT_PARENT}','workspace','project-parent','Project parent','Body','hidden','user','user',1,1,'[]'),
      ('${PARENT}','workspace','workspace-parent','Workspace parent','Body',NULL,'user','user',1,1,'[]');
    INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at)
    VALUES ('current-project-rev','hidden-page','Sensitive','user',2);
  `)
  const move = `/wiki/hidden-page/move${scope}`
  const restore = `/wiki/hidden-page/revisions/hidden-rev/restore${scope}`
  const stored = db.sqlite.prepare("SELECT parent_id, content, version FROM wiki_pages WHERE id = 'hidden-page'")
  return { db, request, requestAs, canonical, move, restore, stored }
}

describe('wiki forms in a selected project', () => {
  afterEach(closeDatabases)

  test('rechecks project grants and redirects successful Wiki actions within the selected project', async () => {
    const { db, request, canonical, move, restore, stored } = projectActions()
    const [article, historyPage] = await Promise.all([
      responseBody(request(canonical)),
      responseBody(request('/wiki/hidden-guide/revisions/hidden-rev?workspace=team&projectId=hidden')),
    ])
    const baseRevisionId = 'current-project-rev'

    expect({
      move: article.includes('method="post" action="/wiki/hidden-page/move?workspace=team&amp;projectId=hidden"'),
      restore: historyPage.includes(
        'method="post" action="/wiki/hidden-page/revisions/hidden-rev/restore?workspace=team&amp;projectId=hidden"',
      ),
      revision: historyPage.includes(`<input type="hidden" name="baseRevisionId" value="${baseRevisionId}">`),
    }).toStrictEqual({ move: true, restore: true, revision: true })

    const moveBody = postForm({ parentId: PROJECT_PARENT })
    const restoreBody = postForm({ baseRevisionId })
    const before = stored.get()
    db.sqlite.exec("UPDATE group_project_grants SET role = 'viewer'")

    expect([await statusOf(request(move, moveBody)), await statusOf(request(restore, restoreBody))]).toStrictEqual([
      403, 403,
    ])
    expect(stored.get()).toStrictEqual(before)

    db.sqlite.exec("UPDATE group_project_grants SET role = 'member'")
    const invalid = await request(move, postForm({ parentId: PARENT }))

    expect([invalid.status, stored.get()]).toStrictEqual([400, before])

    const moved = await request(move, moveBody)
    const restored = await request(restore, restoreBody)

    expect({
      move: [moved.status, moved.headers.get('location')],
      restore: [restored.status, restored.headers.get('location')],
      parent: stored.get()?.parent_id,
      content: stored.get()?.content,
    }).toStrictEqual({
      move: [303, canonical],
      restore: [303, canonical],
      parent: PROJECT_PARENT,
      content: 'Hidden revision',
    })
  })
})

const revisionFixture = (): WikiFixture & { history: () => unknown[] } => {
  const { db, request, requestAs } = fixture()
  db.sqlite.exec(`
    INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at)
    VALUES ('current-rev','page','Current content','user',2);
  `)
  const history = db.sqlite.prepare("SELECT content FROM wiki_revisions WHERE page_id = 'page' ORDER BY rowid")
  return { db, request, requestAs, history: () => history.all().map((revision) => revision.content) }
}

describe('wiki revision restore forms', () => {
  afterEach(closeDatabases)

  afterAll(dispose)

  test('rejects cross-origin restoration and restoration without a base revision', async () => {
    const { request, history } = revisionFixture()
    const baseRevisionId = 'current-rev'
    const before = history()
    const foreign = await request(RESTORE_GUIDE, crossOrigin({ baseRevisionId }))
    const missing = await request(RESTORE_GUIDE, postForm())
    const empty = await request(RESTORE_GUIDE, postForm({ baseRevisionId: '' }))

    expect([foreign.status, missing.status, empty.status]).toStrictEqual([403, 400, 400])
    expect(history()).toStrictEqual(before)
  })

  test('can restore the most recent historical snapshot when its ID is also the base revision', async () => {
    const { request } = fixture()
    const restored = await request(RESTORE_GUIDE, postForm({ baseRevisionId: 'rev' }))
    const updated = await responseBody(request(GUIDE))

    expect(restored.status).toBe(303)
    expect(updated).toMatch(/<div[^>]* class="markdown-content [^"]*">\s*<p>Initial<\/p>\s*<\/div>/u)
  })

  test('rejects a stale revision restore and keeps the newer Wiki publication and its history', async () => {
    const { db, request, history } = revisionFixture()
    const edit = `/wiki/guide/edit${WORKSPACE_SCOPE}`
    const fields = editPreconditions(db, 'guide')
    const published = await request(
      edit,
      postForm({ ...fields, title: 'Guide', content: 'A newer publication', intent: 'publish' }),
    )

    expect(published.status).toBe(303)

    const publishedHistory = history()
    const stale = await request(RESTORE_GUIDE, postForm({ baseRevisionId: 'current-rev' }))
    const current = await responseBody(request(GUIDE))

    expect({
      status: stale.status,
      history: history(),
    }).toStrictEqual({ status: 409, history: publishedHistory })
    expect(current).toMatch(/<div[^>]* class="markdown-content [^"]*">\s*<p>A newer publication<\/p>\s*<\/div>/u)

    const { baseRevisionId } = editPreconditions(db, 'guide')
    const restored = await request(RESTORE_GUIDE, postForm({ baseRevisionId }))
    const updated = await responseBody(request(GUIDE))

    expect({
      status: restored.status,
      location: restored.headers.get('location'),
      history: history(),
      content: /<div[^>]* class="markdown-content [^"]*">\s*<p>Initial<\/p>\s*<\/div>/u.test(updated),
    }).toStrictEqual({
      status: 303,
      location: GUIDE,
      history: [...publishedHistory, 'A newer publication'],
      content: true,
    })
  })
})
