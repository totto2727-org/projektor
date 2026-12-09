import { afterAll, afterEach, assert, describe, expect, test } from '@effect/vitest'

import { makeWikiFixture, postForm, responseBody } from './wiki-test-fixture.ts'

const { closeDatabases, dispose, fixture } = makeWikiFixture()
type WikiRequest = ReturnType<typeof fixture>['request']
const scope = '?workspace=team&scope=workspace'
const page = `/wiki/reopened-draft${scope}`
const edit = `/wiki/reopened-draft/edit${scope}`
const title = 'Reopened draft'

const editFields = (html: string): { baseRevisionId: string; expectedDraftRevision: string } => {
  const base = /<input type="hidden" name="baseRevisionId" value(?:="(?<value>[^"]*)")?>/u.exec(html)
  const draft = /<input type="hidden" name="expectedDraftRevision" value(?:="(?<value>[^"]*)")?>/u.exec(html)
  assert(base && draft, 'Expected the native edit form preconditions')
  return { baseRevisionId: base.groups?.value ?? '', expectedDraftRevision: draft.groups?.value ?? '' }
}

const publish = async (request: WikiRequest, content: string): Promise<void> => {
  const fields = editFields(await responseBody(request(edit)))
  const response = await request(edit, postForm({ ...fields, title, content, intent: 'publish' }))
  assert(response.status === 303)
}

const startDraftScenario = async (hasRevision: boolean): Promise<{ request: WikiRequest; other: WikiRequest }> => {
  const { db, request, requestAs } = fixture()
  db.sqlite.exec(`INSERT INTO workspace_members (workspace_id,user_id,role,joined_at)
    VALUES ('workspace','other-user','member',1)`)
  const other = requestAs('other@example.test')
  const created = await request(
    `/wiki/new${scope}`,
    postForm({ title, slug: 'reopened-draft', content: 'Initial publication' }),
  )
  assert(created.status === 303)
  if (hasRevision) {
    await publish(other, 'Earlier revision')
  }
  return { request, other }
}

describe('reopening a Wiki draft after another publication', () => {
  afterEach(closeDatabases)

  afterAll(dispose)

  test.each([false, true])('keeps the saved draft base (has revision: %s)', async (hasRevision) => {
    const { request, other } = await startDraftScenario(hasRevision)
    const original = editFields(await responseBody(request(edit)))

    expect(Boolean(original.baseRevisionId)).toBe(hasRevision)

    const saved = await request(
      edit,
      postForm({ ...original, title, content: 'Private first draft', intent: 'save-draft' }),
    )
    assert(saved.status === 303)

    await publish(other, 'Intervening publication')

    const reopened = editFields(await responseBody(request(edit)))
    const resaved = await request(
      edit,
      postForm({ ...reopened, title, content: 'Private revised draft', intent: 'save-draft' }),
    )
    assert(resaved.status === 303)
    const next = editFields(await responseBody(request(edit)))
    const attempted = await request(
      edit,
      postForm({ ...next, title, content: 'Private revised draft', intent: 'publish' }),
    )
    const recovery = await attempted.text()
    const current = await responseBody(request(page))
    const retained = await responseBody(request(edit))

    expect({
      reopened: reopened.baseRevisionId,
      resaved: next.baseRevisionId,
      publication: attempted.status,
      recovery: recovery.includes('Private revised draft'),
      current: current.includes('<p>Intervening publication</p>'),
      savedDraft: retained.includes('Discard private draft'),
      retainedText: retained.includes('>Private revised draft</textarea>'),
    }).toStrictEqual({
      reopened: original.baseRevisionId,
      resaved: original.baseRevisionId,
      publication: 409,
      recovery: true,
      current: true,
      savedDraft: true,
      retainedText: true,
    })
  })
})
