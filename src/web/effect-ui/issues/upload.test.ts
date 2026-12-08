import { assert, describe, expect, test, vi } from '@effect/vitest'
import { Data, Iterable, Predicate } from 'effect'

import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_NOT_FOUND,
  HTTP_OK,
} from '#contracts/http-status.ts'
import { ATTACHMENT_UPLOAD_PATH } from '@/effect-ui/attachments/contract.ts'

import { HTTP_SEE_OTHER, REMOVE_ATTACHMENT_PATH } from './contract.ts'
import { detailPath, fixture, postFields, issueIdentity, readPage } from './test-fixture.ts'
import type { Fixture } from './test-fixture.ts'

const browserOrigin = 'https://projektor.example'
const browserAccept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
const bytes = 'Native browser upload'
const filename = 'proof.txt'
const target = { workspaceSlug: 'workspace', entityType: 'issue', entityId: 'issue-a' }
const newFile = (contents: string): File => new File([contents], filename, { type: 'text/plain' })

const multipartRequest = (file: File, origin = browserOrigin): RequestInit => {
  const body = new FormData()
  Iterable.forEach(Object.entries(target), ([name, value]) => {
    body.append(name, value)
  })
  body.set('file', file)
  body.set('returnTo', 'https://untrusted.example/')
  return { method: 'POST', headers: { accept: browserAccept, origin }, body }
}

const expectSafeFailure = (html: string, message: string): void => {
  expect(html).toContain(`<p role="alert">${message}</p>`)
  expect(html).toContain(`<a href="${detailPath}">Go back</a>`)
  expect(html).toContain(`action="${ATTACHMENT_UPLOAD_PATH}" method="post" enctype="multipart/form-data"`)
  expect(html).toContain('id="attachment-upload-file" type="file" name="file" required')

  Iterable.forEach(Object.entries(target), ([name, value]) => {
    expect(html).toContain(`<input type="hidden" name="${name}" value="${value}">`)
  })
}

const downloadLink = /<a[^>]* download\b[^>]*>proof\.txt<\/a>/u
const DeletionFailure = Data.TaggedError('DeletionFailure')<{ message: string }>
const removalSubmission = (sqlite: Fixture['sqlite']): RequestInit => {
  const attachmentId = sqlite.prepare('SELECT id FROM attachments WHERE filename = ?').get(filename)?.id
  assert(Predicate.isString(attachmentId))
  return postFields({ ...issueIdentity, attachmentId })
}

describe('native attachment removal', () => {
  test('keeps an uploaded file and its bytes after storage deletion fails, then removes both on retry', async () => {
    const { request, env, sqlite } = fixture()
    const uploaded = await request(ATTACHMENT_UPLOAD_PATH, multipartRequest(newFile(bytes)))

    expect(uploaded.status).toBe(HTTP_SEE_OTHER)

    const removal = removalSubmission(sqlite)
    vi.spyOn(env.R2, 'delete').mockRejectedValueOnce(new DeletionFailure({ message: 'private deletion failure' }))
    const failed = await request(REMOVE_ATTACHMENT_PATH, removal)
    const failure = await failed.text()
    const retained = await readPage(request(detailPath))
    const stored = await env.R2.list()
    const survivingObject = await env.R2.get(stored.objects[0].key)

    expect({
      status: failed.status,
      bytes: await survivingObject?.text(),
      downloadable: downloadLink.test(retained),
      leaked: failure.includes('private deletion failure'),
    }).toStrictEqual({ status: HTTP_INTERNAL_SERVER_ERROR, bytes, downloadable: true, leaked: false })

    const removed = await request(REMOVE_ATTACHMENT_PATH, removal)
    const reloaded = await readPage(request(detailPath))
    const after = await env.R2.list()

    expect({
      status: removed.status,
      location: removed.headers.get('location'),
      objects: after.objects,
    }).toStrictEqual({ status: HTTP_SEE_OTHER, location: detailPath, objects: [] })
    expect(reloaded).not.toMatch(/<a[^>]* download\b/u)
  })
})

describe('native issue attachment HTML forms', () => {
  test('uploads a real multipart body once and redirects to the authorized canonical issue', async () => {
    const { request, env } = fixture()
    const result = await request(ATTACHMENT_UPLOAD_PATH, multipartRequest(newFile(bytes)))

    expect(result.status).toBe(HTTP_SEE_OTHER)
    expect(result.headers.get('location')).toBe(detailPath)

    const stored = await env.R2.list()

    expect(stored.objects).toHaveLength(1)

    const object = await env.R2.get(stored.objects[0].key)

    await expect(object?.text()).resolves.toBe(bytes)

    const updated = await readPage(request(detailPath))

    expect(updated).toMatch(downloadLink)
  })

  test('rejects a cross-origin submission without writing or exposing a retry form', async () => {
    const { request, env } = fixture()
    const result = await request(ATTACHMENT_UPLOAD_PATH, multipartRequest(newFile(bytes), 'https://untrusted.example'))

    expect(result.status).toBe(HTTP_FORBIDDEN)

    const failure = await result.text()
    const stored = await env.R2.list()

    expect(failure).not.toMatch(/<form\b/u)
    expect(stored.objects).toHaveLength(0)
  })

  test('hides the upload form after archiving and rejects a previously valid upload target', async () => {
    const { request, sqlite, env } = fixture()
    const init = multipartRequest(newFile(bytes))
    sqlite.exec("UPDATE projects SET archived_at = 1 WHERE id = 'project-a'")
    const result = await request(ATTACHMENT_UPLOAD_PATH, init)

    expect(result.status).toBe(HTTP_NOT_FOUND)
    await expect(result.text()).resolves.not.toMatch(/<form\b/u)

    const archivedResult = await request(detailPath)

    expect(archivedResult.status).toBe(HTTP_OK)
    await expect(archivedResult.text()).resolves.not.toContain(`action="${ATTACHMENT_UPLOAD_PATH}"`)

    const stored = await env.R2.list()

    expect(stored.objects).toHaveLength(0)
  })

  test('explains an invalid file and retains the authorized issue in a fresh retry form', async () => {
    const { request, env } = fixture()
    const result = await request(ATTACHMENT_UPLOAD_PATH, multipartRequest(newFile('')))

    expect(result.status).toBe(HTTP_BAD_REQUEST)
    expect(result.headers.get('content-type')).toMatch(/^text\/html/u)

    const failure = await result.text()
    expectSafeFailure(failure, 'Select a file and a valid attachment target.')
    const stored = await env.R2.list()

    expect(stored.objects).toHaveLength(0)

    const recovered = await request(ATTACHMENT_UPLOAD_PATH, multipartRequest(newFile(bytes)))

    expect(recovered.headers.get('location')).toBe(detailPath)
  })

  test('compensates an actual SQLite metadata failure and permits a clean retry without leaking details', async () => {
    const { request, sqlite, env } = fixture()
    sqlite.exec(
      "CREATE TRIGGER reject_issue_attachment BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT, 'private storage details'); END",
    )
    const result = await request(ATTACHMENT_UPLOAD_PATH, multipartRequest(newFile(bytes)))

    expect(result.status).toBe(HTTP_INTERNAL_SERVER_ERROR)

    const failure = await result.text()

    expect(failure).not.toContain('private storage details')

    expectSafeFailure(failure, 'The upload could not be completed.')
    const stored = await env.R2.list()

    expect(stored.objects).toHaveLength(0)

    sqlite.exec('DROP TRIGGER reject_issue_attachment')
    const recovered = await request(ATTACHMENT_UPLOAD_PATH, multipartRequest(newFile(bytes)))

    expect(recovered.status).toBe(HTTP_SEE_OTHER)
  })
})
