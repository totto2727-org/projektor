import { Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { sqliteRowFields } from '#tests/sqlite-records.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import { CREATE_RELATION_PATH, issueRelationsAnchor, REMOVE_RELATION_PATH } from './relations-contract.ts'
import {
  detailPath,
  fixture,
  formMarkup,
  formPost,
  issueIdentity,
  sectionMarkup,
  submit,
  readPage,
} from './test-fixture.ts'
import type { Fixture } from './test-fixture.ts'

const sourceRelations = `${detailPath}#${issueRelationsAnchor}`
const targetDetail = '/projects/B/issues/1/second-project-issue?workspace=workspace'
const relationSection = (html: string): string => sectionMarkup(html, `id="${issueRelationsAnchor}"`)
const hiddenLink = '12345678-1234-4123-a123-123456789abc'
const unrelatedLink = '12345678-1234-4123-a123-123456789def'
const rows = ({ sqlite }: Fixture): ReturnType<typeof sqliteRowFields>[] =>
  sqlite
    .prepare('SELECT source_issue_id, target_issue_id, type FROM issue_links ORDER BY id')
    .all()
    .map((row) => sqliteRowFields(row))
const expectRecovery = (html: string, escapedTarget: string): void => {
  expect(html).toContain(`href="${sourceRelations}">Return to issue relations</a>`)
  expect(formMarkup(html, CREATE_RELATION_PATH)).toContain(`name="target" value="${escapedTarget}"`)
}
const createForm = (html: string, fields: Readonly<Record<string, string>>): RequestInit => {
  expect(formMarkup(html, CREATE_RELATION_PATH)).toMatch(/<option value="relates_to" selected>/u)
  return formPost(html, CREATE_RELATION_PATH, { identity: issueIdentity, fields: { type: 'relates_to', ...fields } })
}
const removeForm = (linkId: string): RequestInit =>
  submit(
    new URLSearchParams({
      workspaceSlug: 'workspace',
      projectId: 'project-a',
      issueId: 'issue-a',
      linkId,
    }),
  )

describe('native issue relations', () => {
  test('creates and removes a cross-project relation, with correct direction on each authorized issue', async () => {
    const database = fixture()
    const { request } = database
    const page = await readPage(request(detailPath))
    const form = createForm(page, { type: 'blocked_by', target: ' b-1 ' })
    const created = await request(CREATE_RELATION_PATH, form)
    expect([created.status, created.headers.get('location')]).toStrictEqual([HTTP_SEE_OTHER, sourceRelations])
    expect(rows(database)).toStrictEqual([{ source_issue_id: 'issue-b', target_issue_id: 'issue-a', type: 'blocks' }])
    const [source, target] = await Promise.all([request(detailPath), request(targetDetail)])
    const sourceSection = relationSection(await source.text())
    expect(sourceSection).toContain(`<span>Blocked by</span><a class="underline break-words" href="${targetDetail}">`)
    expect(relationSection(await target.text())).toContain(
      `<span>Blocks</span><a class="underline break-words" href="${detailPath}">`,
    )
    const linkId = database.sqlite.prepare('SELECT id FROM issue_links').get()?.id
    assert(Predicate.isString(linkId))
    const removed = await request(
      REMOVE_RELATION_PATH,
      formPost(sourceSection, REMOVE_RELATION_PATH, {
        identity: {
          ...issueIdentity,
          linkId,
        },
      }),
    )
    expect([removed.status, removed.headers.get('location'), rows(database)]).toStrictEqual([
      HTTP_SEE_OTHER,
      sourceRelations,
      [],
    ])
  })

  test('rejects duplicate and malformed relations without writing again, retaining bounded draft and safe recovery', async () => {
    const database = fixture()
    const { request } = database
    const page = await readPage(request(detailPath))
    const form = createForm(page, { target: 'B-1', returnTo: 'https://untrusted.example' })
    const first = await request(CREATE_RELATION_PATH, form)
    const duplicate = await request(CREATE_RELATION_PATH, form)
    expect([first.status, duplicate.status]).toStrictEqual([HTTP_SEE_OTHER, HTTP_CONFLICT])
    const conflict = await duplicate.text()
    expect(conflict).toContain('<p role="alert">This link already exists</p>')
    expectRecovery(conflict, 'B-1')
    const malformed = createForm(page, { target: '<invalid>', type: 'script' })
    const failure = await request(CREATE_RELATION_PATH, malformed)
    expect(failure.status).toBe(HTTP_BAD_REQUEST)
    expectRecovery(await failure.text(), '&lt;invalid&gt;')
    expect(rows(database)).toHaveLength(1)
  })

  test('scopes visibility and both mutation endpoints to the current issue, workspace, and visible links', async () => {
    const database = fixture()
    const { request, sqlite, insertIssue } = database
    insertIssue({ id: 'another-visible', number: 2 })
    sqlite.exec(`
      INSERT INTO issue_links VALUES
        ('${hiddenLink}','workspace-a','issue-a','hidden-issue','relates_to','user-a',1),
        ('${unrelatedLink}','workspace-a','issue-b','another-visible','relates_to','user-a',1);
    `)
    const page = await readPage(request(detailPath))
    expect(relationSection(page)).toContain('No related issues.')
    const hidden = await request(CREATE_RELATION_PATH, createForm(page, { target: 'H-1' }))
    const otherWorkspace = await request(CREATE_RELATION_PATH, createForm(page, { target: 'O-1' }))
    const forged = await request(REMOVE_RELATION_PATH, removeForm(unrelatedLink))
    const hiddenRemove = await request(REMOVE_RELATION_PATH, removeForm(hiddenLink))
    expect([hidden.status, otherWorkspace.status, forged.status, hiddenRemove.status]).toStrictEqual([
      HTTP_NOT_FOUND,
      HTTP_NOT_FOUND,
      HTTP_NOT_FOUND,
      HTTP_NOT_FOUND,
    ])
    expect(rows(database)).toHaveLength(2)
  })

  test('checks origin and current project write access before applying either side of a relation', async () => {
    const database = fixture()
    const { request, sqlite } = database
    const page = await readPage(request(detailPath))
    const form = createForm(page, { target: 'B-1' })
    const foreign = await request(CREATE_RELATION_PATH, { ...form, headers: { origin: 'https://untrusted.example' } })
    expect(foreign.status).toBe(HTTP_FORBIDDEN)
    sqlite.exec("UPDATE group_project_grants SET role = 'viewer' WHERE project_id = 'project-b'")
    const denied = await request(CREATE_RELATION_PATH, form)
    expect(denied.status).toBe(HTTP_FORBIDDEN)
    expect(rows(database)).toStrictEqual([])
  })
})
