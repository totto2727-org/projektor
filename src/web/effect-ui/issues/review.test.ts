import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import { HTTP_SEE_OTHER } from './contract.ts'
import { REVIEW_FOCUS, REVIEW_NOTE_PATH, REVIEW_STATUS_PATH } from './review-contract.ts'
import {
  detailPath,
  fixture,
  formMarkup,
  formPost,
  hiddenField,
  issueIdentity,
  readPage,
  sectionMarkup,
  submit,
} from './test-fixture.ts'
import type { Fixture } from './test-fixture.ts'

const focusPath = `${detailPath}&tab=${REVIEW_FOCUS}#${REVIEW_FOCUS}`
const target = { ...issueIdentity, attachmentId: 'file-a' }
const noteText = 'Please double-check the reference before release.'

const readReview = async (request: Fixture['request'], path = detailPath): Promise<string> => {
  const response = await request(path)
  const html = await response.text()
  assert(response.status === HTTP_OK, html)
  return sectionMarkup(html, `id="${REVIEW_FOCUS}"`)
}

const saveStatus = async (request: Fixture['request'], fields: Record<string, string> = {}): Promise<Response> => {
  const body = new URLSearchParams({ ...target, status: 'fixing', ...fields })
  return request(REVIEW_STATUS_PATH, submit(body))
}

const saveNote = async (request: Fixture['request'], fields: Record<string, string> = {}): Promise<Response> => {
  const body = new URLSearchParams({ ...issueIdentity, body: noteText, ...fields })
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
    const selected = await request(
      REVIEW_STATUS_PATH,
      formPost(initial, REVIEW_STATUS_PATH, { identity: { ...target, status: 'fixing' } }),
    )
    const editing = await readReview(request, focusPath)
    const saved = await request(
      REVIEW_STATUS_PATH,
      formPost(editing, REVIEW_STATUS_PATH, { identity: target, fields: { status: 'in_review' } }),
    )
    const waiting = await readReview(request, focusPath)
    const savedStatus = persistedStatus(sqlite)
    const remove = hiddenField('status', 'clear')
    const removeForm = formMarkup(waiting, REVIEW_STATUS_PATH, remove)
    const cleared = await request(
      REVIEW_STATUS_PATH,
      formPost(removeForm, REVIEW_STATUS_PATH, { identity: { ...target, status: 'clear' } }),
    )
    const available = await readReview(request, focusPath)
    expect({
      selectionStatus: selected.status,
      selectionLink: selected.headers.get('location'),
      saveStatus: saved.status,
      savedStatus,
      clearStatus: cleared.status,
    }).toMatchObject({
      selectionStatus: HTTP_SEE_OTHER,
      selectionLink: focusPath,
      saveStatus: HTTP_SEE_OTHER,
      savedStatus: 'in_review',
      clearStatus: HTTP_SEE_OTHER,
    })
    expect({
      openPicker: /<details\b[^>]* open\b/u.test(initial),
      selectedFixing: formMarkup(editing, REVIEW_STATUS_PATH).includes('<option value="fixing" selected>'),
      removeButton: /<button\b[^>]*>Remove from review<\/button>/u.test(removeForm),
      selectableAgain: /<details\b[^>]*>.*?<\/details>/su
        .exec(available)?.[0]
        .includes(hiddenField('status', 'fixing')),
      waitingCount: waiting.includes('レビュー待ち: 1件'),
    }).toStrictEqual({
      openPicker: true,
      selectedFixing: true,
      removeButton: true,
      selectableAgain: true,
      waitingCount: true,
    })
  })

  test('keeps completed targets out of the active list and candidate picker', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec("UPDATE attachments SET review_status = 'changes_requested' WHERE id = 'file-a'")
    const editing = await readReview(request, focusPath)
    const saved = await request(
      REVIEW_STATUS_PATH,
      formPost(editing, REVIEW_STATUS_PATH, { identity: target, fields: { status: 'done' } }),
    )
    const viewed = await readReview(request, focusPath)
    expect({
      status: saved.status,
      state: persistedStatus(sqlite),
    }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      state: 'done',
    })
    expect(viewed).toMatch(/<h2\b[^>]*>レビュー対象 \(0\)<\/h2>/u)
    expect(viewed).not.toMatch(/<li\b/u)
    expect(viewed).toContain(`href="${detailPath}">課題全体に戻る</a>`)
  })
})

describe('native issue review notes and authorization', () => {
  test('writes a review note once as an issue comment and redirects beside the review targets', async () => {
    const { request, sqlite } = fixture()
    const editing = await readReview(request, focusPath)
    const saved = await request(
      REVIEW_NOTE_PATH,
      formPost(editing, REVIEW_NOTE_PATH, { identity: issueIdentity, fields: { body: noteText } }),
    )
    const reloaded = await readPage(request(focusPath))
    expect({
      status: saved.status,
      location: saved.headers.get('location'),
      comment: persistedNote(sqlite),
    }).toMatchObject({
      status: HTTP_SEE_OTHER,
      location: focusPath,
      comment: { body: noteText, author_id: 'user-a', issue_id: 'issue-a' },
    })
    expect(formMarkup(editing, REVIEW_NOTE_PATH)).toMatch(/<textarea\b[^>]* name="body" required\b/u)
    const comments = sectionMarkup(reloaded, 'id="issue-comments"')
    const visibleNotes = [...comments.matchAll(new RegExp(`<p>${RegExp.escape(noteText)}</p>`, 'gu'))]
    expect(visibleNotes).toHaveLength(1)
  })

  test('rejects cross-origin, invalid status, and cross-issue submissions before a write', async () => {
    const { request, sqlite } = fixture()
    seedForeignTarget(sqlite)
    const page = await readReview(request)
    const crossOrigin = await request(REVIEW_NOTE_PATH, {
      ...formPost(page, REVIEW_NOTE_PATH, { identity: issueIdentity, fields: { body: noteText } }),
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
