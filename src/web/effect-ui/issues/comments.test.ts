// @vitest-environment jsdom

import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { sqliteRowFields } from '#tests/sqlite-records.ts'

import { DELETE_COMMENT_PATH, EDIT_COMMENT_PATH, issueCommentsAnchor } from './comments-contract.ts'
import { HTTP_SEE_OTHER } from './contract.ts'
import { detailPath, fixture, formSubmission, parse, submit } from './test-fixture.ts'
import type { Fixture } from './test-fixture.ts'

const commentsLocation = `${detailPath}#${issueCommentsAnchor}`
const commentPanel = `#${issueCommentsAnchor}`
const foreignAuthor = 'other-user'
const visibleComment = (page: Document): HTMLElement => {
  const entry = page.querySelector(`${commentPanel} li`)
  assert(entry instanceof HTMLElement)
  return entry
}
const storedComment = ({ sqlite }: Fixture): unknown =>
  sqliteRowFields(sqlite.prepare("SELECT body FROM issue_comments WHERE id = 'comment-a'").get())
const directCommentPost = (fields: Partial<Record<'body' | 'commentId' | 'workspaceSlug', string>>): RequestInit =>
  submit(
    new URLSearchParams({
      workspaceSlug: 'workspace',
      projectId: 'project-a',
      issueId: 'issue-a',
      commentId: 'comment-a',
      ...fields,
    }),
  )

describe('native issue comment controls', () => {
  test('updates and deletes the signed-in author’s comment using rendered forms', async () => {
    const database = fixture()
    const { request } = database
    const page = await parse(await request(detailPath))
    const edit = formSubmission(visibleComment(page), EDIT_COMMENT_PATH, { body: '**Edited comment**' })
    const saved = await request(EDIT_COMMENT_PATH, edit)
    expect([saved.status, saved.headers.get('location'), storedComment(database)]).toStrictEqual([
      HTTP_SEE_OTHER,
      commentsLocation,
      { body: '**Edited comment**' },
    ])
    const updated = visibleComment(await parse(await request(detailPath)))
    expect(updated.querySelector('.rendered-markdown strong')?.textContent).toBe('Edited comment')
    const removed = await request(DELETE_COMMENT_PATH, formSubmission(updated, DELETE_COMMENT_PATH, {}))
    expect([removed.status, removed.headers.get('location'), storedComment(database)]).toStrictEqual([
      HTTP_SEE_OTHER,
      commentsLocation,
      undefined,
    ])
  })

  test('leaves storage unchanged on invalid input and recovers exact text after a real SQLite failure', async () => {
    const database = fixture()
    const { request, sqlite } = database
    const page = await parse(await request(detailPath))
    const blank = formSubmission(visibleComment(page), EDIT_COMMENT_PATH, { body: '   \n' })
    const invalid = await request(EDIT_COMMENT_PATH, blank)
    expect([invalid.status, storedComment(database)]).toStrictEqual([HTTP_BAD_REQUEST, { body: 'Existing comment' }])
    sqlite.exec(
      "CREATE TRIGGER reject_comment_update BEFORE UPDATE ON issue_comments BEGIN SELECT RAISE(ABORT, 'private DB details'); END",
    )
    const body = '  Revised text <tag>\n'
    const edit = formSubmission(visibleComment(page), EDIT_COMMENT_PATH, { body })
    const failed = await request(EDIT_COMMENT_PATH, edit)
    const recovered = await parse(failed)
    expect({
      status: failed.status,
      body: recovered.querySelector('textarea')?.value,
      href: recovered.querySelector('main a')?.getAttribute('href'),
      leaked: recovered.body.textContent.includes('private DB details'),
      stored: storedComment(database),
    }).toStrictEqual({
      status: HTTP_INTERNAL_SERVER_ERROR,
      body,
      href: commentsLocation,
      leaked: false,
      stored: { body: 'Existing comment' },
    })
    sqlite.exec('DROP TRIGGER reject_comment_update')
    const retried = await request(EDIT_COMMENT_PATH, formSubmission(recovered, EDIT_COMMENT_PATH, {}))
    expect([retried.status, storedComment(database)]).toStrictEqual([HTTP_SEE_OTHER, { body: body.trim() }])
  })

  test('rejects cross-origin and cross-issue requests and verifies comment ownership in Core', async () => {
    const database = fixture()
    const { request, sqlite } = database
    sqlite.exec(`
      INSERT INTO users (id,email,name,created_at) VALUES ('${foreignAuthor}','other@example.test','Other author',1);
      UPDATE issue_comments SET author_id = '${foreignAuthor}' WHERE id = 'comment-a';
      INSERT INTO issue_comments (id,issue_id,author_id,body,created_at,updated_at) VALUES ('comment-b','issue-b','user-a','Other issue comment',1,1);
    `)
    const page = await parse(await request(detailPath))
    expect(visibleComment(page).querySelector('form')).toBeNull()
    const edit = await request(EDIT_COMMENT_PATH, directCommentPost({ body: 'Not my comment' }))
    const remove = await request(DELETE_COMMENT_PATH, directCommentPost({}))
    const wrongIssue = await request(DELETE_COMMENT_PATH, directCommentPost({ commentId: 'comment-b' }))
    const foreign = await request(EDIT_COMMENT_PATH, {
      ...directCommentPost({ body: 'Wrong origin' }),
      headers: { origin: 'https://untrusted.example' },
    })
    expect([edit.status, remove.status, wrongIssue.status, foreign.status, storedComment(database)]).toStrictEqual([
      HTTP_FORBIDDEN,
      HTTP_FORBIDDEN,
      HTTP_NOT_FOUND,
      HTTP_FORBIDDEN,
      { body: 'Existing comment' },
    ])
  })

  test('workspace moderation can delete another author’s comment but cannot edit it', async () => {
    const database = fixture()
    const { request, sqlite } = database
    sqlite.exec(`
      INSERT INTO users (id,email,name,created_at) VALUES ('${foreignAuthor}','other@example.test','Other author',1);
      UPDATE issue_comments SET author_id = '${foreignAuthor}' WHERE id = 'comment-a';
      UPDATE workspace_members SET role = 'admin' WHERE workspace_id = 'workspace-a' AND user_id = 'user-a';
    `)
    const entry = visibleComment(await parse(await request(detailPath)))
    expect(entry.querySelector(`form[action="${EDIT_COMMENT_PATH}"]`)).toBeNull()
    const edited = await request(EDIT_COMMENT_PATH, directCommentPost({ body: 'Moderator attempted edit' }))
    const removed = await request(DELETE_COMMENT_PATH, formSubmission(entry, DELETE_COMMENT_PATH, {}))
    expect([edited.status, removed.status, storedComment(database)]).toStrictEqual([
      HTTP_FORBIDDEN,
      HTTP_SEE_OTHER,
      undefined,
    ])
  })
})
