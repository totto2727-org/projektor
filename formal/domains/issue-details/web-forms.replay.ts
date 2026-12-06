import { assert, describe, expect, test } from '@effect/vitest'
import { Predicate } from 'effect'

import { HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { sqliteRowFields } from '#tests/sqlite-records.ts'
import { DELETE_COMMENT_PATH, EDIT_COMMENT_PATH } from '@/effect-ui/issues/comments-contract.ts'
import {
  ADD_COMMENT_PATH,
  CREATE_URL_ATTACHMENT_PATH,
  HTTP_SEE_OTHER,
  ISSUES_PATH,
  REMOVE_ATTACHMENT_PATH,
  UPDATE_ASSIGNEE_PATH,
  UPDATE_PRIORITY_PATH,
  UPDATE_STATUS_PATH,
} from '@/effect-ui/issues/contract.ts'
import { CREATE_RELATION_PATH, REMOVE_RELATION_PATH } from '@/effect-ui/issues/relations-contract.ts'
import { REVIEW_NOTE_PATH, REVIEW_STATUS_PATH } from '@/effect-ui/issues/review-contract.ts'
import { detailPath, fixture, issueIdentity, postFields, readPage } from '@/effect-ui/issues/test-fixture.ts'
import type { Fixture } from '@/effect-ui/issues/test-fixture.ts'

const assigneeUuid = '11111111-1111-4111-8111-111111111111'
const statusUuid = '22222222-2222-4222-8222-222222222222'

const queryOne = (sqlite: Fixture['sqlite'], sql: string, param?: string): unknown => {
  const stmt = sqlite.prepare(sql)
  const raw = Predicate.isString(param) ? stmt.get(param) : stmt.get()
  return sqliteRowFields(raw)
}

describe('issue-details Web POST routes: comments, attachments, and review (Core SQLite)', () => {
  test('renders detail and search pages and runs comment CRUD via Web POST routes', async () => {
    const { request, sqlite } = fixture()
    const initialHtml = await readPage(request(detailPath))
    expect(initialHtml).toContain('Original issue')
    const listHtml = await readPage(request(`${ISSUES_PATH}?workspace=workspace&q=Original`))
    expect(listHtml).toContain('Original issue')

    const added = await request(ADD_COMMENT_PATH, postFields({ ...issueIdentity, body: 'Web form comment' }))
    expect(added.status).toBe(HTTP_SEE_OTHER)
    const created = queryOne(sqlite, 'SELECT id, body FROM issue_comments WHERE body = ?', 'Web form comment')
    assert(Predicate.isObject(created) && Predicate.isString(created.id))

    const edited = await request(
      EDIT_COMMENT_PATH,
      postFields({ ...issueIdentity, commentId: created.id, body: 'Web form edited comment' }),
    )
    expect(edited.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, 'SELECT body FROM issue_comments WHERE id = ?', created.id)).toStrictEqual({
      body: 'Web form edited comment',
    })

    const removed = await request(DELETE_COMMENT_PATH, postFields({ ...issueIdentity, commentId: created.id }))
    expect(removed.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, 'SELECT id FROM issue_comments WHERE id = ?', created.id)).toBeUndefined()
  })

  test('runs URL attachment, review status, review note, and attachment removal via Web POST routes', async () => {
    const { request, sqlite } = fixture()
    const urlFields = { ...issueIdentity, url: 'https://example.test/spec-link', label: 'Spec link' }
    const createdUrl = await request(CREATE_URL_ATTACHMENT_PATH, postFields(urlFields))
    expect(createdUrl.status).toBe(HTTP_SEE_OTHER)
    const urlRow = queryOne(sqlite, "SELECT id, kind FROM attachments WHERE url = 'https://example.test/spec-link'")
    assert(Predicate.isObject(urlRow) && Predicate.isString(urlRow.id))
    expect(urlRow.kind).toBe('url')

    const reviewFields = { ...issueIdentity, attachmentId: urlRow.id, status: 'in_review' }
    const setReview = await request(REVIEW_STATUS_PATH, postFields(reviewFields))
    expect(setReview.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, 'SELECT review_status FROM attachments WHERE id = ?', urlRow.id)).toStrictEqual({
      review_status: 'in_review',
    })

    const noteFields = { ...issueIdentity, body: 'Review note form' }
    const reviewNote = await request(REVIEW_NOTE_PATH, postFields(noteFields))
    expect(reviewNote.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, 'SELECT body FROM issue_comments WHERE body = ?', 'Review note form')).toStrictEqual({
      body: 'Review note form',
    })

    const removedUrl = await request(REMOVE_ATTACHMENT_PATH, postFields({ ...issueIdentity, attachmentId: urlRow.id }))
    expect(removedUrl.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, 'SELECT id FROM attachments WHERE id = ?', urlRow.id)).toBeUndefined()
  })
})

describe('issue-details Web POST routes: fields, relations, and negative controls (Core SQLite)', () => {
  test('updates assignee, priority, status, and issue relations via Web POST routes', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec(`
      INSERT INTO users (id,email,name,created_at) VALUES ('${assigneeUuid}','assignee@example.test','Assignee',1);
      INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace-a','${assigneeUuid}','member',1);
      INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default) VALUES ('${statusUuid}','workspace-a','completed','Completed','done',2,0);
    `)
    const setAssignee = await request(UPDATE_ASSIGNEE_PATH, postFields({ ...issueIdentity, assigneeId: assigneeUuid }))
    expect(setAssignee.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, "SELECT assignee_id FROM issues WHERE id = 'issue-a'")).toStrictEqual({
      assignee_id: assigneeUuid,
    })

    const setPriority = await request(UPDATE_PRIORITY_PATH, postFields({ ...issueIdentity, priority: 'high' }))
    expect(setPriority.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, "SELECT priority FROM issues WHERE id = 'issue-a'")).toStrictEqual({ priority: 'high' })

    const setStatus = await request(UPDATE_STATUS_PATH, postFields({ ...issueIdentity, statusId: statusUuid }))
    expect(setStatus.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, "SELECT status_id FROM issues WHERE id = 'issue-a'")).toStrictEqual({
      status_id: statusUuid,
    })

    const relFields = { ...issueIdentity, type: 'blocks', target: 'B-1' }
    const createdRel = await request(CREATE_RELATION_PATH, postFields(relFields))
    expect(createdRel.status).toBe(HTTP_SEE_OTHER)
    const relRow = queryOne(sqlite, 'SELECT id FROM issue_links')
    assert(Predicate.isObject(relRow) && Predicate.isString(relRow.id))
    const removedRel = await request(REMOVE_RELATION_PATH, postFields({ ...issueIdentity, linkId: relRow.id }))
    expect(removedRel.status).toBe(HTTP_SEE_OTHER)
    expect(queryOne(sqlite, 'SELECT id FROM issue_links')).toBeUndefined()
  })

  test('negative controls: rejects non-author edit, cross-project review, cross-origin POST, and archived review', async () => {
    const { request, sqlite } = fixture()
    sqlite.exec(`
      INSERT INTO users (id,email,name,created_at) VALUES ('other-user','other@example.test','Other',1);
      INSERT INTO issue_comments (id,issue_id,author_id,body,created_at,updated_at)
      VALUES ('foreign-author-comment','issue-a','other-user','Do not mutate',2,2);
      INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at)
      VALUES ('cross-project-att','workspace-a','url','','Cross project','text/uri-list',0,'https://example.test/b','issue','issue-b','user-a',2);
    `)

    const badEditFields = { ...issueIdentity, commentId: 'foreign-author-comment', body: 'Hijacked' }
    const badEdit = await request(EDIT_COMMENT_PATH, postFields(badEditFields))
    expect(badEdit.status).toBe(HTTP_FORBIDDEN)
    expect(queryOne(sqlite, "SELECT body FROM issue_comments WHERE id = 'foreign-author-comment'")).toStrictEqual({
      body: 'Do not mutate',
    })

    const crossFields = { ...issueIdentity, attachmentId: 'cross-project-att', status: 'in_review' }
    const crossReview = await request(REVIEW_STATUS_PATH, postFields(crossFields))
    expect(crossReview.status).toBe(HTTP_NOT_FOUND)
    expect(queryOne(sqlite, "SELECT review_status FROM attachments WHERE id = 'cross-project-att'")).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- Verify nullable review_status column stays NULL on rejected mutation.
      review_status: null,
    })

    const crossOrigin = await request(
      ADD_COMMENT_PATH,
      postFields({ ...issueIdentity, body: 'Cross origin attack' }, 'https://evil.example'),
    )
    expect(crossOrigin.status).toBe(HTTP_FORBIDDEN)

    sqlite.exec("UPDATE projects SET archived_at = 100 WHERE id = 'project-a'")
    const archivedFields = { ...issueIdentity, attachmentId: 'file-a', status: 'fixing' }
    const archivedReview = await request(REVIEW_STATUS_PATH, postFields(archivedFields))
    expect(archivedReview.status).toBe(HTTP_FORBIDDEN)
    const detailStillReadable = await request(detailPath)
    expect(detailStillReadable.status).toBe(HTTP_OK)
  })
})
