// @vitest-environment jsdom

import { afterAll, afterEach, assert, describe, expect, test } from 'vite-plus/test'

import { formAction, makeWikiFixture, page, postForm, revisionFields, statusOf } from './wiki-test-fixture.ts'

const { closeDatabases, dispose, fixture } = makeWikiFixture()
const WORKSPACE_SCOPE = '?workspace=team&scope=workspace'
const GUIDE = `/wiki/guide${WORKSPACE_SCOPE}`
const PARENT = '10000000-0000-4000-8000-000000000001'
const DESCENDANT = '10000000-0000-4000-8000-000000000002'
const PROJECT_PARENT = '10000000-0000-4000-8000-000000000003'
const PARENT_OPTIONS = 'select[name="parentId"] option'

const crossOrigin = (body: Record<string, string>): RequestInit => ({
  ...postForm(body),
  headers: { origin: 'https://other.test' },
})

const restoreForm = (document: Document): { action: string; baseRevisionId: string } => {
  const action = formAction(document, 'Restore this revision')
  const base = document.querySelector<HTMLInputElement>('input[name="baseRevisionId"]')
  assert(base)
  return { action, baseRevisionId: base.value }
}

describe('wiki move forms', () => {
  afterEach(closeDatabases)

  test('moves a Wiki page from an old slug to another parent, then back to the root', async () => {
    const { db, request } = fixture()
    db.sqlite.exec(`
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags)
    VALUES ('${PARENT}','workspace','folder','Folder','Folder body','user','user',1,1,'[]');
    INSERT INTO wiki_redirects (id,workspace_id,old_slug,page_id,created_at) VALUES ('alias','workspace','old-guide','page',1);
  `)
    const article = await page(await request(`/wiki/old-guide${WORKSPACE_SCOPE}`))
    const action = formAction(article, 'Move page')
    expect([...article.querySelectorAll(PARENT_OPTIONS)].map((option) => option.getAttribute('value'))).toStrictEqual([
      '',
      PARENT,
    ])
    expect(article.querySelector('label[for="wiki-parent"]')?.textContent).toBe('New parent page')

    const parent = db.sqlite.prepare("SELECT parent_id FROM wiki_pages WHERE id = 'page'")
    const moved = await request(action, postForm({ parentId: PARENT }))
    const updated = await page(await request(GUIDE))
    expect({
      status: moved.status,
      location: moved.headers.get('location'),
      parent: parent.get()?.parent_id,
      nestedPage: updated.querySelector('nav ul ul a[aria-current="page"]')?.textContent,
    }).toStrictEqual({ status: 303, location: GUIDE, parent: PARENT, nestedPage: 'Guide' })

    const rooted = await request(formAction(updated, 'Move page'), postForm({ parentId: '' }))
    expect([rooted.status, rooted.headers.get('location')]).toStrictEqual([303, GUIDE])
    expect(parent.get()?.parent_id).toBeNull()
  })

  test('denies cross-origin, cyclic, invisible, and missing destinations without modifying the Wiki page', async () => {
    const { db, request } = fixture()
    db.sqlite.exec(`
    INSERT INTO wiki_pages (id,workspace_id,slug,title,content,parent_id,created_by_id,updated_by_id,created_at,updated_at,tags)
    VALUES ('${DESCENDANT}','workspace','descendant','Descendant','Body','page','user','user',1,1,'[]');
  `)
    const action = formAction(await page(await request(GUIDE)), 'Move page')
    const stored = db.sqlite.prepare("SELECT parent_id, version FROM wiki_pages WHERE id = 'page'")
    const before = stored.get()
    const foreign = await request(action, crossOrigin({ parentId: '' }))
    const cycle = await request(action, postForm({ parentId: DESCENDANT }))
    const hidden = await request(action, postForm({ parentId: 'hidden-page' }))
    const missing = await request(action, postForm({}))
    expect([foreign.status, cycle.status, hidden.status, missing.status]).toStrictEqual([403, 400, 404, 400])
    expect(stored.get()).toStrictEqual(before)
  })
})

type WikiFixture = ReturnType<typeof fixture>
const projectActions = async (): Promise<
  WikiFixture & {
    canonical: string
    move: string
    restore: ReturnType<typeof restoreForm>
    stored: ReturnType<WikiFixture['db']['sqlite']['prepare']>
  }
> => {
  const { db, request } = fixture()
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
  const move = formAction(await page(await request(canonical)), 'Move page')
  const restore = restoreForm(await page(await request(`/wiki/hidden-guide/revisions/hidden-rev${scope}`)))
  const stored = db.sqlite.prepare("SELECT parent_id, content, version FROM wiki_pages WHERE id = 'hidden-page'")
  return { db, request, canonical, move, restore, stored }
}

describe('wiki forms in a selected project', () => {
  afterEach(closeDatabases)

  test('rechecks project grants and redirects successful Wiki actions within the selected project', async () => {
    const { db, request, canonical, move, restore, stored } = await projectActions()
    const { baseRevisionId } = restore
    expect(baseRevisionId).toBe('current-project-rev')
    const moveBody = postForm({ parentId: PROJECT_PARENT })
    const restoreBody = postForm({ baseRevisionId })
    const before = stored.get()
    db.sqlite.exec("UPDATE group_project_grants SET role = 'viewer'")
    expect([
      await statusOf(request(move, moveBody)),
      await statusOf(request(restore.action, restoreBody)),
    ]).toStrictEqual([403, 403])
    expect(stored.get()).toStrictEqual(before)

    db.sqlite.exec("UPDATE group_project_grants SET role = 'member'")
    const invalid = await request(move, postForm({ parentId: PARENT }))
    expect([invalid.status, stored.get()]).toStrictEqual([400, before])
    const moved = await request(move, moveBody)
    const restored = await request(restore.action, restoreBody)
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

const revisionFixture = async (): Promise<{
  request: WikiFixture['request']
  restore: ReturnType<typeof restoreForm>
  history: () => unknown[]
}> => {
  const { db, request } = fixture()
  db.sqlite.exec(`
    INSERT INTO wiki_revisions (id,page_id,content,author_id,created_at)
    VALUES ('current-rev','page','Current content','user',2);
  `)
  const restore = restoreForm(await page(await request(`/wiki/guide/revisions/rev${WORKSPACE_SCOPE}`)))
  const history = db.sqlite.prepare("SELECT content FROM wiki_revisions WHERE page_id = 'page' ORDER BY rowid")
  return { request, restore, history: () => history.all().map((revision) => revision.content) }
}

describe('wiki revision restore forms', () => {
  afterEach(closeDatabases)

  afterAll(dispose)

  test('rejects cross-origin restoration and restoration without a base revision', async () => {
    const { request, restore, history } = await revisionFixture()
    const { action, baseRevisionId } = restore
    const before = history()
    const foreign = await request(action, crossOrigin({ baseRevisionId }))
    const missing = await request(action, postForm({}))
    const empty = await request(action, postForm({ baseRevisionId: '' }))
    expect([foreign.status, missing.status, empty.status]).toStrictEqual([403, 400, 400])
    expect(history()).toStrictEqual(before)
  })

  test('can restore the most recent historical snapshot when its ID is also the base revision', async () => {
    const { request } = fixture()
    const { action, baseRevisionId } = restoreForm(
      await page(await request(`/wiki/guide/revisions/rev${WORKSPACE_SCOPE}`)),
    )
    expect(baseRevisionId).toBe('rev')
    const restored = await request(action, postForm({ baseRevisionId }))
    const updated = await page(await request(GUIDE))
    expect([restored.status, updated.querySelector('.markdown-content')?.textContent]).toStrictEqual([303, 'Initial'])
  })

  test('uses the rendered base revision and keeps a later Wiki publication and its history on conflict', async () => {
    const { request, restore, history } = await revisionFixture()
    expect(restore.baseRevisionId).toBe('current-rev')
    const edit = `/wiki/guide/edit${WORKSPACE_SCOPE}`
    const fields = revisionFields(await page(await request(edit)))
    const published = await request(
      edit,
      postForm({ ...fields, title: 'Guide', content: 'A newer publication', intent: 'publish' }),
    )
    expect(published.status).toBe(303)
    const publishedHistory = history()
    const stale = await request(restore.action, postForm({ baseRevisionId: restore.baseRevisionId }))
    const current = await page(await request(GUIDE))
    expect({
      status: stale.status,
      history: history(),
      content: current.querySelector('.markdown-content')?.textContent,
    }).toStrictEqual({ status: 409, history: publishedHistory, content: 'A newer publication' })

    const refreshed = restoreForm(await page(await request(`/wiki/guide/revisions/rev${WORKSPACE_SCOPE}`)))
    const restored = await request(refreshed.action, postForm({ baseRevisionId: refreshed.baseRevisionId }))
    const updated = await page(await request(GUIDE))
    expect({
      status: restored.status,
      location: restored.headers.get('location'),
      content: updated.querySelector('.markdown-content')?.textContent,
      history: history(),
    }).toStrictEqual({
      status: 303,
      location: GUIDE,
      content: 'Initial',
      history: [...publishedHistory, 'A newer publication'],
    })
  })
})
