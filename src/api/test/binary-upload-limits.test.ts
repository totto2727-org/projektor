import { describe, expect, test } from '@effect/vitest'
import { Iterable } from 'effect'

import { BYTES_PER_KIBIBYTE, BYTES_PER_MEBIBYTE, MAX_UPLOAD_SIZE } from '#contracts/file-limits.ts'

import { ENTITY_ID } from './files-test-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, seedFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { ErrorMessageResponse, readNativeJson } from './response-json.ts'

const boundary = 'projektor-test-upload'
const chunkKibibytes = 64
const logoMaxMebibytes = 2
const logoMaxBytes = logoMaxMebibytes * BYTES_PER_MEBIBYTE
const attachments = `\r\n--${boundary}\r\nContent-Disposition: form-data; name="entityType"\r\n\r\nissue\r\n--${boundary}\r\nContent-Disposition: form-data; name="entityId"\r\n\r\n${ENTITY_ID}`

const multipart = (size: number, fields = '', paddingBytes = 0): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder()
  const chunk = new Uint8Array(chunkKibibytes * BYTES_PER_KIBIBYTE)
  const payload = function* (bytes: number): Generator<Uint8Array> {
    yield* Iterable.take(
      Iterable.makeBy(() => chunk),
      Math.floor(bytes / chunk.byteLength),
    )
    const remaining = bytes % chunk.byteLength
    if (remaining > 0) {
      yield chunk.subarray(0, remaining)
    }
  }
  const parts = function* (): Generator<Uint8Array> {
    yield encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="upload.png"\r\nContent-Type: image/png\r\n\r\n`,
    )
    yield* payload(size)
    if (paddingBytes > 0) {
      yield encoder.encode(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="padding"\r\n\r\n`)
      yield* payload(paddingBytes)
    }
    yield encoder.encode(`${fields}\r\n--${boundary}--\r\n`)
  }
  const chunks = parts()
  return new ReadableStream({
    pull(controller) {
      const part = chunks.next()
      if (part.done === true) {
        controller.close()
      } else {
        controller.enqueue(part.value)
      }
    },
  })
}

const send = async (path: string, credentials: HeadersInit, body: ReadableStream<Uint8Array>): Promise<Response> => {
  const headers = new Headers(credentials)
  headers.set('Content-Type', `multipart/form-data; boundary=${boundary}`)
  const request = new Request(`http://localhost${path}`, { body, headers, method: 'POST' })

  expect(request.headers.has('Content-Length')).toBe(false)

  return fetchNativeApi(request)
}

describe('bounds headerless multipart uploads on the native Core binding', () => {
  test('accepts an attachment exactly at the file limit including multipart framing', async () => {
    const { token, workspace } = await seedFixture({ role: 'owner' })
    const response = await send(
      '/api/files',
      authHeaders(token, workspace.slug),
      multipart(MAX_UPLOAD_SIZE, attachments),
    )

    expect(response.status).toBe(201)

    const row = await env.DB.prepare('SELECT size FROM attachments WHERE workspace_id = ?')
      .bind(workspace.id)
      .first<{ size: number }>()

    expect(row?.size).toBe(MAX_UPLOAD_SIZE)
  })

  test('rejects an attachment one byte over the file limit without writing metadata or R2', async () => {
    const { token, workspace } = await seedFixture({ role: 'owner' })
    const response = await send(
      '/api/files',
      authHeaders(token, workspace.slug),
      multipart(MAX_UPLOAD_SIZE + 1, attachments),
    )

    expect(response.status).toBe(413)

    const { error } = await readNativeJson(response, ErrorMessageResponse)

    expect(error).toBe('File too large (max 50 MB)')

    const rows = await env.DB.prepare('SELECT id FROM attachments WHERE workspace_id = ?').bind(workspace.id).all()

    expect(rows.results).toStrictEqual([])

    const stored = await env.R2.list({ prefix: `${workspace.id}/` })

    expect(stored.objects).toStrictEqual([])
  })

  test('accepts a logo exactly at the file limit including multipart framing', async () => {
    const { token, workspace } = await seedFixture({ role: 'owner' })
    const path = `/api/workspaces/${workspace.slug}/brand/logo`
    const response = await send(path, authHeaders(token, workspace.slug), multipart(logoMaxBytes))

    expect(response.status).toBe(201)

    const stored = await env.R2.list({ prefix: `${workspace.id}/brand-logo/` })

    expect(stored.objects.map(({ size }) => size)).toStrictEqual([logoMaxBytes])
  })

  test.each([
    {
      label: 'file exceeds its own limit',
      size: logoMaxBytes + 1,
      paddingBytes: 0,
      message: 'Logo too large (max 2 MB)',
    },
    {
      label: 'other fields exceed the envelope limit',
      size: 1,
      paddingBytes: logoMaxBytes + BYTES_PER_MEBIBYTE,
      message: 'Multipart upload too large',
    },
  ])('rejects a logo when $label without changing D1 or writing R2', async ({ size, paddingBytes, message }) => {
    const { token, workspace } = await seedFixture({ role: 'owner' })
    const path = `/api/workspaces/${workspace.slug}/brand/logo`
    const getBrand = async (): Promise<unknown> =>
      env.DB.prepare('SELECT brand FROM workspaces WHERE id = ?').bind(workspace.id).first()
    const before = await getBrand()
    const response = await send(path, authHeaders(token, workspace.slug), multipart(size, '', paddingBytes))

    expect(response.status).toBe(413)

    const { error } = await readNativeJson(response, ErrorMessageResponse)

    expect(error).toBe(message)
    await expect(getBrand()).resolves.toStrictEqual(before)

    const stored = await env.R2.list({ prefix: `${workspace.id}/` })

    expect(stored.objects).toStrictEqual([])
  })

  test('treats malformed multipart as invalid input, not a size breach', async () => {
    const { token, workspace } = await seedFixture({ role: 'owner' })
    const path = `/api/workspaces/${workspace.slug}/brand/logo`
    const response = await send(path, authHeaders(token, workspace.slug), new Blob(['invalid multipart']).stream())

    expect(response.status).toBe(400)

    const { error } = await readNativeJson(response, ErrorMessageResponse)

    expect(error).toBe('Expected multipart/form-data')
  })
})
