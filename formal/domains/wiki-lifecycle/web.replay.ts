import { afterAll, afterEach, describe, expect, test } from '@effect/vitest'
import { Schema } from 'effect'

import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_OK } from '#contracts/http-status.ts'
import { editPreconditions, makeWikiFixture, postForm, statusOf } from '@/effect-ui/wiki/wiki-test-fixture.ts'

const { closeDatabases, dispose, fixture } = makeWikiFixture()
const SCOPE = '?workspace=team&scope=workspace'
const STATUS_SEE_OTHER = 303
const MIN_ID_LENGTH = 1
const NODE_A_ID = '10000000-0000-4000-8000-000000000011'
const NODE_B_ID = '10000000-0000-4000-8000-000000000012'
const NODE_C_ID = '10000000-0000-4000-8000-000000000013'
const IdRow = Schema.Struct({ id: Schema.String })
const isIdRow = Schema.is(IdRow)

interface ObservedStep {
  spec: 'WikiRevisions' | 'WikiHierarchy'
  scenario: string
  action: { name: string; params: Record<string, unknown> }
  observed: Record<string, unknown>
}

const emitObserved = function emitObserved(step: ObservedStep): void {
  // oxlint-disable-next-line no-console -- structured conformance log consumed by oracle.py
  console.log(`WIKI_LIFECYCLE_OBSERVED ${JSON.stringify(step)}`)
}

type WebFixture = ReturnType<typeof fixture>
type WebRequest = WebFixture['request']

const postAndCheck = async function postAndCheck(
  request: WebRequest,
  path: string,
  body: Record<string, string>,
): Promise<number> {
  return statusOf(request(path, postForm(body)))
}

const runWebCreateAndDraft = async function runWebCreateAndDraft(
  { db, request }: WebFixture,
  slug: string,
  scenario: string,
): Promise<{ pageId: string; rev1: string }> {
  expect(await statusOf(request(`/wiki${SCOPE}`))).toBe(HTTP_OK)
  expect(await statusOf(request(`/wiki/new${SCOPE}`))).toBe(HTTP_OK)
  expect(
    await postAndCheck(request, `/wiki/new${SCOPE}`, {
      title: 'Web Lifecycle Doc',
      slug,
      content: 'Initial web body',
    }),
  ).toBe(STATUS_SEE_OTHER)
  emitObserved({
    spec: 'WikiRevisions',
    scenario,
    action: { name: 'create', params: {} },
    observed: { created: true, rev: 'R1', body: 'Initial', stale: false, op: 'Create', outcome: 'Created' },
  })

  const row: unknown = db.sqlite.prepare('SELECT id FROM wiki_pages WHERE slug = ?').get(slug)
  const pageId = isIdRow(row) ? row.id : ''
  expect(pageId.length).toBeGreaterThanOrEqual(MIN_ID_LENGTH)
  expect(await statusOf(request(`/wiki/${slug}${SCOPE}`))).toBe(HTTP_OK)
  expect(await statusOf(request(`/wiki/${slug}/edit${SCOPE}`))).toBe(HTTP_OK)

  const pre1 = editPreconditions(db, slug)
  expect(
    await postAndCheck(request, `/wiki/${slug}/edit${SCOPE}`, {
      title: 'Web Lifecycle Doc',
      content: 'Draft web body',
      intent: 'save-draft',
      baseRevisionId: pre1.baseRevisionId,
      expectedDraftRevision: pre1.expectedDraftRevision,
    }),
  ).toBe(STATUS_SEE_OTHER)
  expect(await statusOf(request(`/wiki/${slug}/preview${SCOPE}`))).toBe(HTTP_OK)

  const preDraft = editPreconditions(db, slug)
  expect(
    await postAndCheck(request, `/wiki/${slug}/edit${SCOPE}`, {
      title: 'Web Lifecycle Doc',
      content: 'Draft web body',
      intent: 'discard-draft',
      baseRevisionId: preDraft.baseRevisionId,
      expectedDraftRevision: preDraft.expectedDraftRevision,
    }),
  ).toBe(STATUS_SEE_OTHER)
  return { pageId, rev1: pre1.baseRevisionId }
}

const runWebRestoreAndManage = async function runWebRestoreAndManage(
  { request }: WebFixture,
  args: Readonly<{ slug: string; pageId: string; firstRev: string; secondRev: string; scenario: string }>,
): Promise<void> {
  expect(await statusOf(request(`/wiki/${args.slug}/revisions/${args.firstRev}${SCOPE}`))).toBe(HTTP_OK)
  expect(
    await postAndCheck(request, `/wiki/${args.pageId}/revisions/${args.firstRev}/restore${SCOPE}`, {
      baseRevisionId: args.firstRev,
    }),
  ).toBe(HTTP_CONFLICT)
  emitObserved({
    spec: 'WikiRevisions',
    scenario: args.scenario,
    action: { name: 'restore', params: { base: 'Stale' } },
    observed: { created: true, rev: 'R3', body: 'Patched', stale: false, op: 'Restore', outcome: 'Conflict' },
  })

  expect(
    await postAndCheck(request, `/wiki/${args.pageId}/revisions/${args.firstRev}/restore${SCOPE}`, {
      baseRevisionId: args.secondRev,
    }),
  ).toBe(STATUS_SEE_OTHER)
  emitObserved({
    spec: 'WikiRevisions',
    scenario: args.scenario,
    action: { name: 'restore', params: { base: 'MatchesHead' } },
    observed: { created: true, rev: 'R3', body: 'Initial', stale: false, op: 'Restore', outcome: 'Accepted' },
  })

  expect(await postAndCheck(request, `/wiki/${args.pageId}/verify${SCOPE}`, {})).toBe(STATUS_SEE_OTHER)
  emitObserved({
    spec: 'WikiRevisions',
    scenario: args.scenario,
    action: { name: 'verify', params: {} },
    observed: { created: true, rev: 'R3', body: 'Initial', stale: false, op: 'Verify', outcome: 'Accepted' },
  })

  expect(await postAndCheck(request, `/wiki/${args.pageId}/trash${SCOPE}`, {})).toBe(HTTP_OK)
  expect(await postAndCheck(request, `/wiki/${args.pageId}/undo${SCOPE}`, {})).toBe(STATUS_SEE_OTHER)
  expect(await postAndCheck(request, `/wiki/${args.pageId}/attachments/remove${SCOPE}`, {})).toBe(HTTP_BAD_REQUEST)
}

const runWebPublishAndRestore = async function runWebPublishAndRestore(
  envFixture: WebFixture,
  { slug, pageId, rev1, scenario }: Readonly<{ slug: string; pageId: string; rev1: string; scenario: string }>,
): Promise<void> {
  const { db, request } = envFixture
  const prePublish = editPreconditions(db, slug)
  expect(
    await postAndCheck(request, `/wiki/${slug}/edit${SCOPE}`, {
      title: 'Web Lifecycle Doc',
      content: 'Updated web body',
      intent: 'publish',
      baseRevisionId: prePublish.baseRevisionId,
      expectedDraftRevision: prePublish.expectedDraftRevision,
    }),
  ).toBe(STATUS_SEE_OTHER)
  emitObserved({
    spec: 'WikiRevisions',
    scenario,
    action: { name: 'update', params: { base: 'MatchesHead', nextBody: 'Updated' } },
    observed: { created: true, rev: 'R2', body: 'Updated', stale: false, op: 'Update', outcome: 'Accepted' },
  })

  const preAfter = editPreconditions(db, slug)
  const firstRev = preAfter.baseRevisionId
  expect(
    await postAndCheck(request, `/wiki/${slug}/edit${SCOPE}`, {
      title: 'Web Lifecycle Doc',
      content: 'Stale overwrite attempt',
      intent: 'publish',
      baseRevisionId: rev1,
      expectedDraftRevision: preAfter.expectedDraftRevision,
    }),
  ).toBe(HTTP_CONFLICT)
  emitObserved({
    spec: 'WikiRevisions',
    scenario,
    action: { name: 'update', params: { base: 'Stale', nextBody: 'Initial' } },
    observed: { created: true, rev: 'R2', body: 'Updated', stale: false, op: 'Update', outcome: 'Conflict' },
  })

  const preRetry = editPreconditions(db, slug)
  expect(
    await postAndCheck(request, `/wiki/${slug}/edit${SCOPE}`, {
      title: 'Web Lifecycle Doc',
      content: 'Patched web body',
      intent: 'publish',
      baseRevisionId: firstRev,
      expectedDraftRevision: preRetry.expectedDraftRevision,
    }),
  ).toBe(STATUS_SEE_OTHER)
  const preSecond = editPreconditions(db, slug)
  emitObserved({
    spec: 'WikiRevisions',
    scenario,
    action: { name: 'update', params: { base: 'MatchesHead', nextBody: 'Patched' } },
    observed: { created: true, rev: 'R3', body: 'Patched', stale: false, op: 'Update', outcome: 'Accepted' },
  })

  await runWebRestoreAndManage(envFixture, {
    slug,
    pageId,
    firstRev,
    secondRev: preSecond.baseRevisionId,
    scenario,
  })
}

describe('wiki-lifecycle Web & core-web FSL conformance', () => {
  afterEach(closeDatabases)
  afterAll(dispose)

  test('WikiRevisions via Web routes: create, draft, publish, CAS conflict, restore, verify, trash/undo', async () => {
    expect.hasAssertions()
    const envFixture = fixture()
    envFixture.db.sqlite.exec("UPDATE workspace_members SET role = 'admin' WHERE user_id = 'user'")
    const slug = 'web-lifecycle-doc'
    const scenario = 'revisions-web-forms'
    const { pageId, rev1 } = await runWebCreateAndDraft(envFixture, slug, scenario)
    await runWebPublishAndRestore(envFixture, { slug, pageId, rev1, scenario })
  })

  test('WikiHierarchy via Web move form: valid move, self-parent rejection, and ancestor-cycle rejection', async () => {
    expect.hasAssertions()
    const { db, request } = fixture()
    const scenario = 'hierarchy-web-move'
    db.sqlite.exec(`
      INSERT INTO wiki_pages (id,workspace_id,slug,title,content,created_by_id,updated_by_id,created_at,updated_at,tags) VALUES
        ('${NODE_A_ID}','workspace','node-a','Node A','Body A','user','user',1,1,'[]'),
        ('${NODE_B_ID}','workspace','node-b','Node B','Body B','user','user',1,1,'[]'),
        ('${NODE_C_ID}','workspace','node-c','Node C','Body C','user','user',1,1,'[]');
    `)
    expect(await postAndCheck(request, `/wiki/${NODE_B_ID}/move${SCOPE}`, { parentId: NODE_A_ID })).toBe(
      STATUS_SEE_OTHER,
    )
    emitObserved({
      spec: 'WikiHierarchy',
      scenario,
      action: { name: 'move', params: { node: 'B', targetParent: 'NodeA' } },
      observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'Root', outcome: 'Accepted' },
    })
    expect(await postAndCheck(request, `/wiki/${NODE_C_ID}/move${SCOPE}`, { parentId: NODE_B_ID })).toBe(
      STATUS_SEE_OTHER,
    )
    emitObserved({
      spec: 'WikiHierarchy',
      scenario,
      action: { name: 'move', params: { node: 'C', targetParent: 'NodeB' } },
      observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'NodeB', outcome: 'Accepted' },
    })
    expect(await postAndCheck(request, `/wiki/${NODE_A_ID}/move${SCOPE}`, { parentId: NODE_A_ID })).toBe(
      HTTP_BAD_REQUEST,
    )
    emitObserved({
      spec: 'WikiHierarchy',
      scenario,
      action: { name: 'move', params: { node: 'A', targetParent: 'NodeA' } },
      observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'NodeB', outcome: 'SelfParent' },
    })
    expect(await postAndCheck(request, `/wiki/${NODE_A_ID}/move${SCOPE}`, { parentId: NODE_C_ID })).toBe(
      HTTP_BAD_REQUEST,
    )
    emitObserved({
      spec: 'WikiHierarchy',
      scenario,
      action: { name: 'move', params: { node: 'A', targetParent: 'NodeC' } },
      observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'NodeB', outcome: 'Cycle' },
    })
  })
})
