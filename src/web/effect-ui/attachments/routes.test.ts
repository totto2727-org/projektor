import { afterAll, describe, expect, test, vi } from '@effect/vitest'
import { Context } from 'effect'
import { HttpRouter } from 'effect/http'

import { BYTES_PER_MEBIBYTE } from '#contracts/file-limits.ts'
import {
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_UNSUPPORTED_MEDIA_TYPE,
} from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { sqliteRowFields } from '#tests/sqlite-records.ts'
import { MAX_SERVER_FUNCTION_UPLOAD_BYTES } from '@/attachments.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { inMemoryR2, testEnvironment } from '@/server/test/resources.ts'
import { featureDatabase, formData } from '@/test/feature-fixture.ts'

import { ATTACHMENT_UPLOAD_PATH } from './contract.ts'
import { attachmentRoutes } from './routes.ts'

const endpoint = new URL(ATTACHMENT_UPLOAD_PATH, 'https://front.example')
const { dispose, handler } = HttpRouter.toWebHandler(attachmentRoutes(), { disableLogger: true })
const fixture = (
  quota?: string,
): {
  submit: (request: Request) => Promise<Response>
  storedBytes: () => Promise<Uint8Array | undefined>
  binaryUrl: () => string | undefined
  writes: () => number
  deletions: () => number
  sqlite: ReturnType<typeof featureDatabase>['sqlite']
} => {
  const { db, sqlite } = featureDatabase()
  const r2 = inMemoryR2()
  const put = vi.spyOn(r2, 'put')
  const remove = vi.spyOn(r2, 'delete')
  const env = testEnvironment(db, 'owner@example.test', { R2: r2, AUTO_JOIN_ROLE: 'none', STORAGE_QUOTA_BYTES: quota })
  const fetch = vi.spyOn(env.CORE, 'fetch')
  return {
    submit: async (request) => {
      const services = await runTestEffect(makeRequestServices(request, env))
      return handler(request, Context.make(RequestServices, services))
    },
    storedBytes: async () => {
      const key = put.mock.calls[0]?.[0] ?? ''
      const object = await r2.get(key)
      return object?.bytes()
    },
    binaryUrl: () => fetch.mock.calls[0]?.[0].url,
    writes: () => put.mock.calls.length,
    deletions: () => remove.mock.calls.length,
    sqlite,
  }
}
const SIZE_KIB = 64
const BYTES_PER_KIB = 1024
const BYTE_VALUES = 256
const bytes = Uint8Array.from({ length: SIZE_KIB * BYTES_PER_KIB }, (_value, index) => index % BYTE_VALUES)

const attachment = (workspaceSlug = 'alpha', origin = endpoint.origin, type = 'image/png'): Request => {
  const form = formData({ workspaceSlug, entityType: 'wiki_page', entityId: 'wiki-1' })
  form.set('file', new File([bytes], 'diagram.png', { type }))
  return new Request(endpoint, { method: 'POST', headers: { origin }, body: form })
}

const multipart = (extra?: Record<string, string>): Headers =>
  new Headers({ 'content-type': 'multipart/form-data; boundary=test', origin: endpoint.origin, ...extra })

const chunkedUpload = (): { request: Request; cancel: ReturnType<typeof vi.fn<() => void>> } => {
  const chunk = new Uint8Array(BYTES_PER_MEBIBYTE)
  const cancel = vi.fn<() => void>()
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      controller.enqueue(chunk)
    },
    cancel,
  })
  const init = { method: 'POST', headers: multipart(), body, duplex: 'half' }
  return { request: new Request(endpoint, init), cancel }
}

const id: unknown = expect.any(String)

describe('native Web attachment upload', () => {
  afterAll(dispose)

  test('writes exact multipart bytes to R2 and metadata to SQLite through the private Core URL', async () => {
    const { submit, storedBytes, binaryUrl, sqlite } = fixture()
    const request = attachment()
    request.headers.set('accept', 'text/html, application/json')
    const response = await submit(request)
    const row = sqlite.prepare('SELECT workspace_id, entity_type, entity_id, size FROM attachments').get()

    expect(response.status).toBe(HTTP_CREATED)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    await expect(response.json()).resolves.toStrictEqual({
      ok: true,
      value: { id, filename: 'diagram.png', contentType: 'image/png', size: bytes.length },
    })
    await expect(storedBytes()).resolves.toStrictEqual(bytes)
    expect({ url: binaryUrl(), row: sqliteRowFields(row) }).toStrictEqual({
      url: 'https://core.internal/files?workspaceId=w1',
      row: { workspace_id: 'w1', entity_type: 'wiki_page', entity_id: 'wiki-1', size: bytes.length },
    })
  })

  test('rejects cross-origin uploads before reading the body', async () => {
    const { submit, writes, binaryUrl } = fixture()
    const request = attachment('alpha', 'https://other.example')
    const response = await submit(request)

    expect(response.status).toBe(HTTP_FORBIDDEN)
    expect(request.bodyUsed).toBe(false)
    expect(writes()).toBe(0)
    expect(binaryUrl()).toBeUndefined()
  })

  test('rejects bearer credentials in place of an interactive browser session', async () => {
    const { submit, writes, binaryUrl } = fixture()
    const request = attachment()
    request.headers.set('authorization', 'Bearer not-an-interactive-session')
    const response = await submit(request)

    expect(response.status).toBe(HTTP_FORBIDDEN)
    expect(writes()).toBe(0)
    expect(binaryUrl()).toBeUndefined()
  })

  test('rejects forged workspace selection before Core binary transfer', async () => {
    const { submit, writes, binaryUrl } = fixture()
    const response = await submit(attachment('beta'))

    expect(response.status).toBe(HTTP_FORBIDDEN)
    expect(writes()).toBe(0)
    expect(binaryUrl()).toBeUndefined()
  })
})

describe('native Web attachment upload (continued)', () => {
  afterAll(dispose)

  test('rejects an advertised body beyond the total cap without reading it', async () => {
    const { submit, writes } = fixture()
    const headers = multipart({ 'content-length': String(MAX_SERVER_FUNCTION_UPLOAD_BYTES + 1) })
    const request = new Request(endpoint, { method: 'POST', headers, body: 'unread body' })
    const response = await submit(request)

    expect(response.status).toBe(HTTP_PAYLOAD_TOO_LARGE)
    expect(request.bodyUsed).toBe(false)
    expect(writes()).toBe(0)
  })

  test('bounds and cancels a streaming request with no Content-Length before multipart parsing', async () => {
    const { submit, writes } = fixture()
    const { request, cancel } = chunkedUpload()
    const response = await submit(request)

    expect(request.headers.has('content-length')).toBe(false)
    expect(response.status).toBe(HTTP_PAYLOAD_TOO_LARGE)
    expect(cancel).toHaveBeenCalledOnce()
    expect(writes()).toBe(0)
  })

  test('keeps Core file type and workspace quota checks', async () => {
    const unsupported = fixture()
    const quota = fixture('3')
    const media = await unsupported.submit(attachment('alpha', endpoint.origin, 'application/octet-stream'))
    const limited = await quota.submit(attachment())

    expect(media.status).toBe(HTTP_UNSUPPORTED_MEDIA_TYPE)
    expect(limited.status).toBe(HTTP_PAYLOAD_TOO_LARGE)
    expect(unsupported.writes()).toBe(0)
    expect(quota.writes()).toBe(0)
  })

  test('compensates failed SQLite writes without exposing private details', async () => {
    const { submit, deletions, sqlite, storedBytes } = fixture()
    sqlite.exec(
      "CREATE TRIGGER reject_metadata BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT, 'private error'); END",
    )
    const response = await submit(attachment())

    expect(response.status).toBe(HTTP_INTERNAL_SERVER_ERROR)
    await expect(response.text()).resolves.not.toContain('private error')
    expect(deletions()).toBe(1)
    await expect(storedBytes()).resolves.toBeUndefined()
  })
})
