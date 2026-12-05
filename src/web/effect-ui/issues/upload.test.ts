import { Data, Iterable, Predicate } from 'effect'
import { JSDOM } from 'jsdom'
import { assert, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'

import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_NOT_FOUND,
  HTTP_OK,
} from '#contracts/http-status.ts'
import { ATTACHMENT_UPLOAD_PATH } from '@/effect-ui/attachments/contract.ts'

import { HTTP_SEE_OTHER, REMOVE_ATTACHMENT_PATH } from './contract.ts'
import { detailPath, fixture } from './test-fixture.ts'

const browserOrigin = 'https://projektor.example'
const browserAccept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
const bytes = 'Native browser upload'
const filename = 'proof.txt'
const newFile = (contents: string): File => new File([contents], filename, { type: 'text/plain' })
const pageReader = (): ((response: Response) => Promise<Document>) => {
  const { window } = new JSDOM()
  onTestFinished(() => {
    window.close()
  })
  return async (response) => new window.DOMParser().parseFromString(await response.text(), 'text/html')
}
const multipartForm = (page: Document, file: File, origin = browserOrigin): { action: string; init: RequestInit } => {
  const form = page.querySelector<HTMLFormElement>(`form[action="${ATTACHMENT_UPLOAD_PATH}"]`)
  assert(Predicate.isNotNullish(form))
  expect(form.querySelector('label[for="attachment-upload-file"]')).not.toBeNull()
  expect(form.querySelector('input[type="file"][name="file"][required]')).not.toBeNull()
  expect(form.querySelector('button[type="submit"]')).not.toBeNull()
  expect(form.enctype).toBe('multipart/form-data')
  const body = new FormData()
  Iterable.forEach(form.querySelectorAll<HTMLInputElement>('input[type="hidden"]'), ({ name, value }) => {
    body.append(name, value)
  })
  body.set('file', file)
  body.set('returnTo', 'https://untrusted.example/')
  return {
    action: form.getAttribute('action') ?? '',
    init: { method: form.method.toUpperCase(), headers: { accept: browserAccept, origin }, body },
  }
}

const safeFailure = (page: Document): { message?: string; returnTo?: string } => ({
  message: page.querySelector('[role="alert"]')?.textContent ?? undefined,
  returnTo: page.querySelector('main a')?.getAttribute('href') ?? undefined,
})

const removalFrom = (detail: Document): RequestInit => {
  const link = detail.querySelector('section[aria-label="Issue attachments"] a[download]')
  const form = link?.closest('li')?.querySelector<HTMLFormElement>(`form[action="${REMOVE_ATTACHMENT_PATH}"]`)
  assert(Predicate.isNotNullish(form))
  const body = new URLSearchParams()
  Iterable.forEach(form.querySelectorAll<HTMLInputElement>('input[name]'), ({ name, value }) => {
    body.set(name, value)
  })
  return { method: form.method, body, headers: { origin: browserOrigin } }
}

const DeletionFailure = Data.TaggedError('DeletionFailure')<{ message: string }>

describe('native attachment removal', () => {
  test('keeps an uploaded file and its bytes after storage deletion fails, then removes both on retry', async () => {
    const { request, env } = fixture()
    const parse = pageReader()
    const page = await parse(await request(detailPath))
    const upload = multipartForm(page, newFile(bytes))
    const uploaded = await request(upload.action, upload.init)
    expect(uploaded.status).toBe(HTTP_SEE_OTHER)
    const updated = await parse(await request(detailPath))
    const removal = removalFrom(updated)
    vi.spyOn(env.R2, 'delete').mockRejectedValueOnce(new DeletionFailure({ message: 'private deletion failure' }))
    const failed = await request(REMOVE_ATTACHMENT_PATH, removal)
    const retained = await parse(await request(detailPath))
    const stored = await env.R2.list()
    const survivingObject = await env.R2.get(stored.objects[0].key)
    expect({
      status: failed.status,
      file: retained.querySelector('a[download]')?.textContent,
      bytes: await survivingObject?.text(),
    }).toStrictEqual({ status: HTTP_INTERNAL_SERVER_ERROR, file: filename, bytes })
    await expect(failed.text()).resolves.not.toContain('private deletion failure')

    const removed = await request(REMOVE_ATTACHMENT_PATH, removal)
    const reloaded = await parse(await request(detailPath))
    const after = await env.R2.list()
    expect({
      status: removed.status,
      location: removed.headers.get('location'),
      downloadLinks: reloaded.querySelectorAll('a[download]').length,
      objects: after.objects,
    }).toStrictEqual({ status: HTTP_SEE_OTHER, location: detailPath, downloadLinks: 0, objects: [] })
  })
})

describe('native issue attachment HTML forms', () => {
  test('uploads a real multipart form once and redirects to the authorized canonical issue', async () => {
    const { request, env } = fixture()
    const parse = pageReader()
    const page = await parse(await request(detailPath))
    const { action, init } = multipartForm(page, newFile(bytes))
    const result = await request(action, init)
    expect(result.status).toBe(HTTP_SEE_OTHER)
    expect(result.headers.get('location')).toBe(detailPath)
    const stored = await env.R2.list()
    expect(stored.objects).toHaveLength(1)
    const object = await env.R2.get(stored.objects[0].key)
    await expect(object?.text()).resolves.toBe(bytes)
    const updated = await parse(await request(detailPath))
    expect(updated.querySelector('section[aria-label="Issue attachments"] a[download]')?.textContent).toBe(filename)
  })

  test('rejects a cross-origin submission without writing or exposing a retry form', async () => {
    const { request, env } = fixture()
    const parse = pageReader()
    const page = await parse(await request(detailPath))
    const { action, init } = multipartForm(page, newFile(bytes), 'https://untrusted.example')
    const result = await request(action, init)
    expect(result.status).toBe(HTTP_FORBIDDEN)
    const failure = await parse(result)
    const stored = await env.R2.list()
    expect(failure.querySelector('form')).toBeNull()
    expect(stored.objects).toHaveLength(0)
  })

  test('hides the upload form after archiving and rejects a previously rendered form', async () => {
    const { request, sqlite, env } = fixture()
    const parse = pageReader()
    const page = await parse(await request(detailPath))
    const { action, init } = multipartForm(page, newFile(bytes))
    sqlite.exec("UPDATE projects SET archived_at = 1 WHERE id = 'project-a'")
    const result = await request(action, init)
    expect(result.status).toBe(HTTP_NOT_FOUND)
    const failure = await parse(result)
    expect(failure.querySelector('form')).toBeNull()
    const archivedResult = await request(detailPath)
    expect(archivedResult.status).toBe(HTTP_OK)
    const archived = await parse(archivedResult)
    expect(archived.querySelector(`form[action="${action}"]`)).toBeNull()
    const stored = await env.R2.list()
    expect(stored.objects).toHaveLength(0)
  })

  test('explains an invalid file and retains the authorized issue in a fresh retry form', async () => {
    const { request, env } = fixture()
    const parse = pageReader()
    const page = await parse(await request(detailPath))
    const { action, init } = multipartForm(page, newFile(''))
    const result = await request(action, init)
    expect(result.status).toBe(HTTP_BAD_REQUEST)
    expect(result.headers.get('content-type')).toMatch(/^text\/html/u)
    const failure = await parse(result)
    expect(safeFailure(failure)).toStrictEqual({
      message: 'Select a file and a valid attachment target.',
      returnTo: detailPath,
    })
    const stored = await env.R2.list()
    expect(stored.objects).toHaveLength(0)
    const retry = multipartForm(failure, newFile(bytes))
    const recovered = await request(retry.action, retry.init)
    expect(recovered.headers.get('location')).toBe(detailPath)
  })

  test('compensates an actual SQLite metadata failure and permits a clean retry without leaking details', async () => {
    const { request, sqlite, env } = fixture()
    const parse = pageReader()
    sqlite.exec(
      "CREATE TRIGGER reject_issue_attachment BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT, 'private storage details'); END",
    )
    const page = await parse(await request(detailPath))
    const { action, init } = multipartForm(page, newFile(bytes))
    const result = await request(action, init)
    expect(result.status).toBe(HTTP_INTERNAL_SERVER_ERROR)
    const failure = await parse(result)
    expect(failure.body.textContent).not.toContain('private storage details')
    expect(safeFailure(failure)).toStrictEqual({ message: 'The upload could not be completed.', returnTo: detailPath })
    const stored = await env.R2.list()
    expect(stored.objects).toHaveLength(0)
    sqlite.exec('DROP TRIGGER reject_issue_attachment')
    const retry = multipartForm(failure, newFile(bytes))
    const recovered = await request(retry.action, retry.init)
    expect(recovered.status).toBe(HTTP_SEE_OTHER)
  })
})
