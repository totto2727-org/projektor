import { afterAll, afterEach, describe, expect, test, vi } from '@effect/vitest'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_PAYLOAD_TOO_LARGE } from '#contracts/http-status.ts'
import { STRUCTURED_BODY_BUDGET } from '#contracts/structured-body-budget.ts'
import { MAX_PAGE_CONTENT_LENGTH } from '#contracts/wiki-limits.ts'

import { makeWikiFixture, ORIGIN, postForm } from './wiki-test-fixture.ts'

const { closeDatabases, dispose, fixture } = makeWikiFixture()
const scope = '?workspace=team&scope=workspace'
const create = `/wiki/new${scope}`

const oversizedForm = (
  origin = ORIGIN,
): {
  cancel: ReturnType<typeof vi.fn<() => void>>
  pull: ReturnType<typeof vi.fn<(controller: ReadableStreamDefaultController<Uint8Array>) => void>>
  init: RequestInit & { body: ReadableStream<Uint8Array>; duplex: 'half' }
} => {
  const cancel = vi.fn<() => void>()
  const chunks = [new Uint8Array(Number(STRUCTURED_BODY_BUDGET)), new Uint8Array([65])]
  const pull = vi.fn<(controller: ReadableStreamDefaultController<Uint8Array>) => void>((controller) => {
    const next = chunks.shift()
    if (next) {
      controller.enqueue(next)
    } else {
      controller.close()
    }
  })
  const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 })
  return {
    cancel,
    pull,
    init: {
      body,
      duplex: 'half',
      method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    },
  }
}

describe('native Wiki form boundaries', () => {
  afterEach(closeDatabases)

  afterAll(dispose)

  test('stores a full page of supplementary Unicode characters from a native URL-encoded form', async () => {
    const { db, request } = fixture()
    const content = '😀'.repeat(MAX_PAGE_CONTENT_LENGTH)
    const response = await request(create, postForm({ title: 'Unicode', slug: 'unicode', content }))

    expect(response.status).toBe(303)

    const stored = db.sqlite.prepare("SELECT content FROM wiki_pages WHERE slug = 'unicode'").get()

    expect(stored?.content).toBe(content)
  })

  test('rejects a chunked form over budget before a write and cancels its stream', async () => {
    const { db, request } = fixture()
    const count = db.sqlite.prepare('SELECT COUNT(*) AS total FROM wiki_pages')
    const before = count.get()
    const { init, cancel } = oversizedForm()
    const response = await request(create, init)

    expect(response.status).toBe(HTTP_PAYLOAD_TOO_LARGE)
    expect(cancel).toHaveBeenCalledOnce()
    expect(count.get()).toStrictEqual(before)
  })

  test('checks origin and management page visibility before reading an oversized form', async () => {
    const { request } = fixture()
    const foreign = oversizedForm('https://other.test')
    const hidden = oversizedForm()
    const rejected = await request(create, foreign.init)
    const invisible = await request(`/wiki/hidden-page/move${scope}`, hidden.init)

    expect([rejected.status, invisible.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_NOT_FOUND])
    expect(foreign.pull).not.toHaveBeenCalled()
    expect(hidden.pull).not.toHaveBeenCalled()
  })

  test('cannot fall back to native multipart parsing for a Wiki text mutation', async () => {
    const { db, request } = fixture()
    const form = new FormData()
    form.set('title', 'Unexpected')
    form.set('slug', 'unexpected')
    const response = await request(create, { method: 'POST', headers: { origin: ORIGIN }, body: form })

    expect(response.status).toBe(HTTP_BAD_REQUEST)
    expect(db.sqlite.prepare("SELECT id FROM wiki_pages WHERE slug = 'unexpected'").get()).toBeUndefined()
  })
})
