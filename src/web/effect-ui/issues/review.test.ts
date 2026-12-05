// @vitest-environment jsdom

import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import { REVIEW_FOCUS, REVIEW_NOTE_PATH, REVIEW_STATUS_PATH } from './review-contract.ts'
import { detailPath, fixture, formSubmission, parse, submit } from './test-fixture.ts'
import type { Fixture } from './test-fixture.ts'

const focusPath = `${detailPath}&tab=${REVIEW_FOCUS}#${REVIEW_FOCUS}`
const statusField = 'select[name="status"] option[selected]'
const target = { workspaceSlug: 'workspace', projectId: 'project-a', issueId: 'issue-a' }
const noteText = 'Please double-check the reference before release.'

const reviewSection = (page: Document): HTMLElement => {
  const section = page.querySelector(`#${REVIEW_FOCUS}`)
  assert(section instanceof HTMLElement)
  return section
}

const readReview = async (request: Fixture['request'], path = detailPath): Promise<HTMLElement> => {
  const response = await request(path)
  assert(response.status === HTTP_OK, await response.clone().text())
  return reviewSection(await parse(response))
}

const saveStatus = async (request: Fixture['request'], fields: Record<string, string> = {}): Promise<Response> => {
  const body = new URLSearchParams({ ...target, attachmentId: 'file-a', status: 'fixing', ...fields })
  return request(REVIEW_STATUS_PATH, submit(body))
}

const saveNote = async (request: Fixture['request'], fields: Record<string, string> = {}): Promise<Response> => {
  const body = new URLSearchParams({ ...target, body: noteText, ...fields })
  return request(REVIEW_NOTE_PATH, submit(body))
}

const persistedStatus = (sqlite: Fixture['sqlite']): unknown =>
  sqlite.prepare('SELECT review_status FROM attachments WHERE id = ?').get('file-a')?.review_status

const reviewChanges = (sqlite: Fixture['sqlite']): unknown =>
  sqlite.prepare('SELECT count(*) AS count FROM attachments WHERE review_status IS NOT NULL').get()?.count

const persistedNote = (sqlite: Fixture['sqlite']): unknown =>
  sqlite.prepare('SELECT issue_id, author_id, body FROM issue_comments WHERE body = ?').get(noteText)

const seedForeignTarget = (sqlite: Fixture['sqlite']): void => {
  sqlite.exec(`
    INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at)
    VALUES ('foreign-review','workspace-b','url','','Foreign reference','text/uri-list',0,'https://example.test/foreign','issue','other-issue','user-a',2);
  `)
}

describe('native issue review targets', () => {
  test('selects, updates, and removes a review target with server-rendered forms', async () => {
    const { request, sqlite } = fixture()
    const initial = await readReview(request)
    const selected = await request(REVIEW_STATUS_PATH, formSubmission(initial, REVIEW_STATUS_PATH, {}))
    const editing = await readReview(request, focusPath)
    const saved = await request(
      REVIEW_STATUS_PATH,
      formSubmission(editing, REVIEW_STATUS_PATH, { status: 'in_review' }),
    )
    const waiting = await readReview(request, focusPath)
    const savedStatus = persistedStatus(sqlite)
    const removeForm = waiting.querySelector('form:has(input[value="clear"])')
    assert(removeForm instanceof HTMLFormElement)
    const removePage = new DOMParser().parseFromString(removeForm.outerHTML, 'text/html')
    const cleared = await request(REVIEW_STATUS_PATH, formSubmission(removePage, REVIEW_STATUS_PATH, {}))
    const available = await readReview(request, focusPath)
    expect({
      originalPicker: initial.querySelector('details')?.hasAttribute('open'),
      selectionStatus: selected.status,
      selectionLink: selected.headers.get('location'),
      initialStatus: editing.querySelector(statusField)?.getAttribute('value'),
      saveStatus: saved.status,
      savedStatus,
      removeButton: removeForm.querySelector('button')?.textContent,
      clearStatus: cleared.status,
      clearState: available.querySelector('details form input[name="status"]')?.getAttribute('value'),
    }).toMatchObject({
      originalPicker: true,
      selectionStatus: HTTP_SEE_OTHER,
      selectionLink: focusPath,
      initialStatus: 'fixing',
      saveStatus: HTTP_SEE_OTHER,
      savedStatus: 'in_review',
      removeButton: 'Remove from review',
      clearStatus: HTTP_SEE_OTHER,
      clearState: 'fixing',
    })
    expect(waiting.textContent).toContain('レビュー待ち: 1件')
  })

  test('keeps completed targets out of the active list and candidate picker', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec("UPDATE attachments SET review_status = 'changes_requested' WHERE id = 'file-a'")
    const editing = await readReview(request, focusPath)
    const saved = await request(REVIEW_STATUS_PATH, formSubmission(editing, REVIEW_STATUS_PATH, { status: 'done' }))
    const viewed = await readReview(request, focusPath)
    expect({
      status: saved.status,
      state: persistedStatus(sqlite),
      heading: viewed.querySelector('h2')?.textContent,
      selectableTargets: viewed.querySelectorAll('li').length,
      allIssueLink: viewed.querySelector('a')?.getAttribute('href'),
    }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      state: 'done',
      heading: 'レビュー対象 (0)',
      selectableTargets: 0,
      allIssueLink: detailPath,
    })
  })
})

describe('native issue review notes and authorization', () => {
  test('writes a review note once as an issue comment and redirects beside the review targets', async () => {
    const { request, sqlite } = fixture()
    const editing = await readReview(request, focusPath)
    const saved = await request(REVIEW_NOTE_PATH, formSubmission(editing, REVIEW_NOTE_PATH, { body: noteText }))
    const reloaded = await parse(await request(focusPath))
    expect({
      required: editing.querySelector('textarea[name="body"]')?.hasAttribute('required'),
      status: saved.status,
      location: saved.headers.get('location'),
      comment: persistedNote(sqlite),
    }).toMatchObject({
      required: true,
      status: HTTP_SEE_OTHER,
      location: focusPath,
      comment: { body: noteText, author_id: 'user-a', issue_id: 'issue-a' },
    })
    const visibleComments = [...reloaded.querySelectorAll('#issue-comments li > div > p')].map(
      (body) => body.textContent,
    )
    expect(visibleComments.filter((body) => body === noteText)).toStrictEqual([noteText])
  })

  test('rejects cross-origin, invalid status, and cross-issue submissions before a write', async () => {
    const { request, sqlite } = fixture()
    seedForeignTarget(sqlite)
    const page = await readReview(request)
    const crossOrigin = await request(REVIEW_NOTE_PATH, {
      ...formSubmission(page, REVIEW_NOTE_PATH, { body: noteText }),
      headers: { origin: 'https://untrusted.example' },
    })
    const badStatus = await saveStatus(request, { status: 'approved' })
    const foreignTarget = await saveStatus(request, { attachmentId: 'foreign-review' })
    const foreignIssue = await saveNote(request, { issueId: 'other-issue' })
    expect({
      failures: [crossOrigin.status, badStatus.status, foreignTarget.status, foreignIssue.status],
      changed: reviewChanges(sqlite),
      note: persistedNote(sqlite),
    }).toStrictEqual({
      failures: [HTTP_FORBIDDEN, HTTP_BAD_REQUEST, HTTP_NOT_FOUND, HTTP_NOT_FOUND],
      changed: 0,
      note: undefined,
    })
  })

  test('leaves the target and comments unchanged when Core grants view but not edit', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec("UPDATE group_project_grants SET role = 'viewer' WHERE project_id = 'project-a'")
    await readReview(request)
    const status = await saveStatus(request)
    const note = await saveNote(request)
    expect({
      failures: [status.status, note.status],
      changed: reviewChanges(sqlite),
      note: persistedNote(sqlite),
    }).toStrictEqual({
      failures: [HTTP_FORBIDDEN, HTTP_FORBIDDEN],
      changed: 0,
      note: undefined,
    })
  })
})
