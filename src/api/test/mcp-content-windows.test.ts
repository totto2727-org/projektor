/*
 * PROJ-892: windowed reads — bodyChars previews on lists, get_wiki_page maxChars/cursor/
 * section/outline, and get_issue's long-body cursor.
 */
import { String, Predicate } from 'effect'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vite-plus/test'

import { outlineOf, sectionOf, windowText } from '#api/mcp/windowing.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { env } from './fixture-api.ts'
import { seedProjectFixture } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'

interface Rpc {
  result?: { content?: { text: string }[]; isError?: boolean }
}

describe('covers PROJ-892: windowing (unit)', () => {
  test('never splits a surrogate pair at the window edge, and the cursor continues losslessly', () => {
    const text = `ab${'😀'.repeat(5)}cd`
    // A three-unit window would split the first two-unit emoji.
    const first = windowText(text, { max: 3 })
    expect(first.text).toBe('ab')
    expect(first.next).toBe('2')
    let out = first.text
    let cursor = first.next
    while (Predicate.isNotNullish(cursor) && String.isNonEmpty(cursor)) {
      const currentWindow = windowText(text, { cursor, max: 3 })
      out += currentWindow.text
      cursor = currentWindow.next
    }
    expect(out).toBe(text)
    expect(first.totalChars).toBe(text.length)
  })

  test('a window smaller than one code point still makes progress (max:1 on an emoji)', () => {
    const text = '😀abc'
    const first = windowText(text, { max: 1 })
    expect(first.text).toBe('😀')
    expect(first.next).toBe('2')
    expect(windowText(text, { cursor: first.next, max: 1 }).text).toBe('a')
  })

  test('rejects a bad cursor', () => {
    const invalidCursor: unknown = expect.objectContaining({
      issues: { fieldErrors: { cursor: ['invalid cursor'] }, formErrors: [] },
      message: 'Validation failed',
    })
    expect(() => windowText('abc', { cursor: 'x', max: 2 })).toThrow(invalidCursor)
    expect(() => windowText('abc', { cursor: '99', max: 2 })).toThrow(invalidCursor)
  })

  test('outline skips code fences and frontmatter; sectionOf stops at the next same-or-higher heading', () => {
    const md =
      '---\ntitle: x\n# not a heading\n---\n# Top\nintro\n## A\na body\n```\n# fake\n```\n### A1\ndeep\n## B\nb body\n'
    expect(outlineOf(md)).toStrictEqual(['# Top', '## A', '### A1', '## B'])
    expect(sectionOf(md, 'A')).toBe('## A\na body\n```\n# fake\n```\n### A1\ndeep')
    expect(sectionOf(md, '## b')).toBe('## B\nb body')
    expect(sectionOf(md, 'nope')).toBeUndefined()
  })
})

describe('covers PROJ-892: MCP tools', () => {
  const prevApiMax = env.RATE_LIMIT_API_MAX
  beforeAll(() => {
    env.RATE_LIMIT_API_MAX = '1000'
  })

  let fixture: Awaited<ReturnType<typeof seedProjectFixture>>
  beforeEach(async () => {
    fixture = await seedProjectFixture()
  })

  afterAll(() => {
    env.RATE_LIMIT_API_MAX = prevApiMax
  })

  const call = async function call(name: string, args: Record<string, unknown> = {}): Promise<Rpc> {
    const res = await fetchNativeApi(
      `http://localhost/mcp/${fixture.workspaceId}`,
      requestOptionsWithBody(
        'POST',
        { Authorization: `Bearer ${fixture.token}`, 'Content-Type': 'application/json' },
        JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: args, name },
        }),
      ),
    )
    const result: Rpc = await res.json()
    return result
  }
  const tool = async function tool<T = Record<string, unknown>>(name: string, args = {}): Promise<T> {
    const body = await call(name, args)
    expect(body.result?.isError, JSON.stringify(body)).toBeUndefined()
    return JSON.parse(body.result?.content?.[0].text ?? 'null') as T
  }

  test('list_issues: bodyChars previews and flags truncation; default has no body', async () => {
    await tool(
      'create_issue',
      fieldsInOrder([
        ['projectId', fixture.projectId],
        ['title', 'Long'],
        ['body', 'z'.repeat(3000)],
      ]),
    )
    await tool(
      'create_issue',
      fieldsInOrder([
        ['projectId', fixture.projectId],
        ['title', 'Short'],
        ['body', 'tiny'],
      ]),
    )

    const none = await tool<{ items: Record<string, unknown>[] }>('list_issues', {})
    expect(none.items.every((item) => !('body' in item))).toBe(true)

    const page = await tool<{ items: Record<string, unknown>[] }>('list_issues', {
      bodyChars: 100,
    })
    const long = page.items.find((item) => item.title === 'Long')
    const short = page.items.find((item) => item.title === 'Short')
    expect(globalThis.String(long?.body)).toHaveLength(100)
    expect(long?.bodyTruncated).toBe(true)
    expect(short?.body).toBe('tiny')
    expect(short).not.toHaveProperty('bodyTruncated')
  })

  test('list_issues: bodyChars is validated (max 1000)', async () => {
    const res = await call('list_issues', { bodyChars: 5000 })
    expect(res.result?.isError).toBe(true)
    expect(res.result?.content?.[0].text).toContain('bodyChars')
  })

  test('get_issue: a body over 16,000 chars is windowed and continues via cursor', async () => {
    // 20,000 chars
    const body = 'abcdefghij'.repeat(2000)
    const created = await tool<{ id: string }>(
      'create_issue',
      fieldsInOrder([
        ['projectId', fixture.projectId],
        ['title', 'Huge'],
        ['body', body],
      ]),
    )
    const first = await tool<{
      body: string
      bodyTruncated?: boolean
      bodyTotalChars: number
      next?: string
    }>('get_issue', { id: created.id })
    expect(first.body).toHaveLength(16_000)
    expect(first.bodyTruncated).toBe(true)
    expect(first.bodyTotalChars).toBe(20_000)
    const second = await tool<{ body: string; next?: string }>(
      'get_issue',
      fieldsInOrder([
        ['id', created.id],
        ['cursor', first.next],
      ]),
    )
    expect(second.next).toBeUndefined()
    expect(first.body + second.body).toBe(body)
  })

  test('get_issue: a short body is returned whole with no window fields', async () => {
    const created = await tool<{ id: string }>(
      'create_issue',
      fieldsInOrder([
        ['projectId', fixture.projectId],
        ['title', 'Small'],
        ['body', 'hello'],
      ]),
    )
    const got = await tool('get_issue', { id: created.id })
    expect(got.body).toBe('hello')
    expect(got).not.toHaveProperty('next')
    expect(got).not.toHaveProperty('bodyTotalChars')
  })

  const makeWiki = async function makeWiki(content: string): Promise<string> {
    const createdPage = await tool<{ slug: string }>(
      'create_wiki_page',
      fieldsInOrder([
        ['title', 'Long Doc'],
        ['content', content],
      ]),
    )
    return createdPage.slug
  }

  test('get_wiki_page: windows by maxChars with totalChars/outline, and the cursor reassembles the page', async () => {
    const content = `# Intro\n${'x'.repeat(50)}\n## Details\n${'y'.repeat(50)}\n`
    const slug = await makeWiki(content)
    const first = await tool<{
      content: string
      totalChars: number
      outline: string[]
      next?: string
      revisionId: string
    }>(
      'get_wiki_page',
      fieldsInOrder([
        ['slug', slug],
        ['maxChars', 40],
      ]),
    )
    expect(first.content).toHaveLength(40)
    expect(first.totalChars).toBe(content.length)
    expect(first.outline).toStrictEqual(['# Intro', '## Details'])
    expect(first).toHaveProperty('revisionId')

    let text = first.content
    let { next } = first
    while (Predicate.isNotNullish(next) && String.isNonEmpty(next)) {
      const segment = await tool<{ content: string; next?: string }>(
        'get_wiki_page',
        fieldsInOrder([
          ['slug', slug],
          ['maxChars', 40],
          ['cursor', next],
        ]),
      )
      text += segment.content
      ;({ next } = segment)
    }
    expect(text).toBe(content)
  })

  test('get_wiki_page: contentTruncated is set on a partial window and absent on a whole page', async () => {
    const slug = await makeWiki(`# T\n${'q'.repeat(200)}`)
    const part = await tool<{ contentTruncated?: boolean }>(
      'get_wiki_page',
      fieldsInOrder([
        ['slug', slug],
        ['maxChars', 50],
      ]),
    )
    expect(part.contentTruncated).toBe(true)
    const whole = await tool('get_wiki_page', { slug })
    expect(whole).not.toHaveProperty('contentTruncated')
  })

  test('get_wiki_page: default window returns a small page whole', async () => {
    const slug = await makeWiki('# Only\nshort')
    const page = await tool<{ content: string; next?: string; totalChars: number }>('get_wiki_page', { slug })
    expect(page.content).toBe('# Only\nshort')
    expect(page.next).toBeUndefined()
    expect(page.totalChars).toBe(12)
  })

  test('get_wiki_page: section returns just that section; a miss returns the outline', async () => {
    const slug = await makeWiki('# Top\nintro\n## Alpha\nalpha text\n## Beta\nbeta text\n')
    const hit = await tool<{ content: string; section: string }>(
      'get_wiki_page',
      fieldsInOrder([
        ['slug', slug],
        ['section', 'alpha'],
      ]),
    )
    expect(hit.content).toBe('## Alpha\nalpha text')

    const miss = await tool<{ sectionFound: boolean; outline: string[]; content?: string }>(
      'get_wiki_page',
      fieldsInOrder([
        ['slug', slug],
        ['section', 'gamma'],
      ]),
    )
    expect(miss.sectionFound).toBe(false)
    expect(miss.outline).toStrictEqual(['# Top', '## Alpha', '## Beta'])
    expect(miss).not.toHaveProperty('content')
  })

  test('get_wiki_page: maxChars is validated and a multi-byte boundary is not split', async () => {
    const slug = await makeWiki('😀'.repeat(10))
    const bad = await call(
      'get_wiki_page',
      fieldsInOrder([
        ['slug', slug],
        ['maxChars', 99_999],
      ]),
    )
    expect(bad.result?.isError).toBe(true)
    const segment = await tool<{ content: string; next?: string }>(
      'get_wiki_page',
      fieldsInOrder([
        ['slug', slug],
        ['maxChars', 3],
      ]),
    )
    expect(segment.content).toBe('😀')
    expect(segment.next).toBe('2')
  })
})
