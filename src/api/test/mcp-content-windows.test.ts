/*
 * PROJ-892: windowed reads — bodyChars previews on lists, get_wiki_page maxChars/cursor/
 * section/outline, and get_issue's long-body cursor.
 */
import { afterAll, assert, beforeAll, beforeEach, describe, expect, test } from '@effect/vitest'
import { Predicate, Result, Schema, String } from 'effect'

import { outlineOf, sectionOf, windowText } from '#api/mcp/windowing.ts'
import type { InputDecoder } from '#contracts/inputs/common.ts'

import { env } from './fixture-api.ts'
import { seedProjectFixture } from './helpers.ts'
import { fetchNativeApi, nativeMcpRequest } from './native-fetch.ts'

const recordResult = Schema.Record(Schema.String, Schema.Unknown)
const decodeRecord = Schema.decodeUnknownResult(recordResult)
const decodeItemsPage = Schema.decodeUnknownResult(Schema.Struct({ items: Schema.Array(recordResult) }))
const decodeId = Schema.decodeUnknownResult(Schema.Struct({ id: Schema.String }))
const decodeSlug = Schema.decodeUnknownResult(Schema.Struct({ slug: Schema.String }))
const decodeIssueWindow = Schema.decodeUnknownResult(
  Schema.Struct({
    body: Schema.String,
    bodyTruncated: Schema.optionalKey(Schema.Boolean),
    bodyTotalChars: Schema.Finite,
    next: Schema.optionalKey(Schema.String),
  }),
)
const decodeBodyPart = Schema.decodeUnknownResult(
  Schema.Struct({ body: Schema.String, next: Schema.optionalKey(Schema.String) }),
)
const decodeContentPart = Schema.decodeUnknownResult(
  Schema.Struct({ content: Schema.String, next: Schema.optionalKey(Schema.String) }),
)
const decodeWikiOutlineWindow = Schema.decodeUnknownResult(
  Schema.Struct({
    content: Schema.String,
    totalChars: Schema.Finite,
    outline: Schema.Array(Schema.String),
    next: Schema.optionalKey(Schema.String),
    revisionId: Schema.optionalKey(Schema.String),
  }),
)
const decodeContentTruncated = Schema.decodeUnknownResult(
  Schema.Struct({ contentTruncated: Schema.optionalKey(Schema.Boolean) }),
)
const decodeWikiPageWindow = Schema.decodeUnknownResult(
  Schema.Struct({ content: Schema.String, next: Schema.optionalKey(Schema.String), totalChars: Schema.Finite }),
)
const decodeSectionHit = Schema.decodeUnknownResult(Schema.Struct({ content: Schema.String, section: Schema.String }))
const decodeMissingSection = Schema.decodeUnknownResult(
  Schema.Struct({
    sectionFound: Schema.Boolean,
    outline: Schema.Array(Schema.String),
    content: Schema.optionalKey(Schema.String),
  }),
)

interface Rpc {
  result?: { content?: { text: string }[]; isError?: boolean }
}

const readWindowTail = (text: string, segment: ReturnType<typeof windowText>): string => {
  if (Predicate.isNullish(segment.next) || !String.isNonEmpty(segment.next)) {
    return segment.text
  }
  return segment.text + readWindowTail(text, windowText(text, { cursor: segment.next, max: 3 }))
}

describe('covers PROJ-892: windowing (unit)', () => {
  test('never splits a surrogate pair at the window edge, and the cursor continues losslessly', () => {
    const text = `ab${'😀'.repeat(5)}cd`
    // A three-unit window would split the first two-unit emoji.
    const first = windowText(text, { max: 3 })

    expect(first.text).toBe('ab')
    expect(first.next).toBe('2')
    expect(readWindowTail(text, first)).toBe(text)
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

interface McpWindowFixture {
  fixture: Awaited<ReturnType<typeof seedProjectFixture>>
}

const call = async function call(
  scenario: McpWindowFixture,
  name: string,
  args?: Record<string, unknown>,
): Promise<Rpc> {
  const res = await fetchNativeApi(
    `http://localhost/mcp/${scenario.fixture.workspaceId}`,
    nativeMcpRequest(
      'tools/call',
      { arguments: args, name },
      { Authorization: `Bearer ${scenario.fixture.token}`, 'Content-Type': 'application/json' },
    ),
  )
  const result: Rpc = await res.json()
  return result
}
const tool = async function tool<A>(
  scenario: McpWindowFixture,
  request: { name: string; args?: Record<string, unknown> },
  decoder: InputDecoder<A>,
): Promise<A> {
  const body = await call(scenario, request.name, request.args)

  expect(body.result?.isError).toBeUndefined()

  const text = body.result?.content?.[0]?.text
  assert.isDefined(text)
  return Result.getOrThrow(decoder(JSON.parse(text)))
}

describe('covers PROJ-892: MCP tools', () => {
  const prevApiMax = env.RATE_LIMIT_API_MAX

  beforeAll(() => {
    env.RATE_LIMIT_API_MAX = '1000'
  })

  beforeEach<McpWindowFixture>(async (scenario) => {
    const fixture = await seedProjectFixture()
    scenario.fixture = fixture
  })

  afterAll(() => {
    env.RATE_LIMIT_API_MAX = prevApiMax
  })

  test<McpWindowFixture>('list_issues: bodyChars previews and flags truncation; default has no body', async (scenario) => {
    await tool(
      scenario,
      {
        name: 'create_issue',
        args: {
          projectId: scenario.fixture.projectId,
          title: 'Long',
          body: 'z'.repeat(3000),
        },
      },
      decodeRecord,
    )
    await tool(
      scenario,
      { name: 'create_issue', args: { projectId: scenario.fixture.projectId, title: 'Short', body: 'tiny' } },
      decodeRecord,
    )

    const none = await tool(scenario, { name: 'list_issues' }, decodeItemsPage)

    expect(none.items.every((item) => !('body' in item))).toBe(true)

    const page = await tool(
      scenario,
      {
        name: 'list_issues',
        args: {
          bodyChars: 100,
        },
      },
      decodeItemsPage,
    )
    const long = page.items.find((item) => item.title === 'Long')
    const short = page.items.find((item) => item.title === 'Short')

    expect(globalThis.String(long?.body)).toHaveLength(100)
    expect(long?.bodyTruncated).toBe(true)
    expect(short?.body).toBe('tiny')
    expect(short).not.toHaveProperty('bodyTruncated')
  })

  test<McpWindowFixture>('list_issues: bodyChars is validated (max 1000)', async (scenario) => {
    const res = await call(scenario, 'list_issues', { bodyChars: 5000 })

    expect(res.result?.isError).toBe(true)
    expect(res.result?.content?.[0].text).toContain('bodyChars')
  })
})

describe('issue MCP body windows', () => {
  const prevApiMax = env.RATE_LIMIT_API_MAX

  beforeAll(() => {
    env.RATE_LIMIT_API_MAX = '1000'
  })

  beforeEach<McpWindowFixture>(async (scenario) => {
    const fixture = await seedProjectFixture()
    scenario.fixture = fixture
  })

  afterAll(() => {
    env.RATE_LIMIT_API_MAX = prevApiMax
  })

  test<McpWindowFixture>('get_issue: a body over 16,000 chars is windowed and continues via cursor', async (scenario) => {
    // 20,000 chars
    const body = 'abcdefghij'.repeat(2000)
    const created = await tool(
      scenario,
      {
        name: 'create_issue',
        args: {
          projectId: scenario.fixture.projectId,
          title: 'Huge',
          body,
        },
      },
      decodeId,
    )
    const first = await tool(scenario, { name: 'get_issue', args: { id: created.id } }, decodeIssueWindow)

    expect(first.body).toHaveLength(16_000)
    expect(first.bodyTruncated).toBe(true)
    expect(first.bodyTotalChars).toBe(20_000)

    const second = await tool(
      scenario,
      {
        name: 'get_issue',
        args: {
          id: created.id,
          cursor: first.next,
        },
      },
      decodeBodyPart,
    )

    expect(second.next).toBeUndefined()
    expect(first.body + second.body).toBe(body)
  })

  test<McpWindowFixture>('get_issue: a short body is returned whole with no window fields', async (scenario) => {
    const created = await tool(
      scenario,
      {
        name: 'create_issue',
        args: {
          projectId: scenario.fixture.projectId,
          title: 'Small',
          body: 'hello',
        },
      },
      decodeId,
    )
    const got = await tool(scenario, { name: 'get_issue', args: { id: created.id } }, decodeRecord)

    expect(got.body).toBe('hello')
    expect(got).not.toHaveProperty('next')
    expect(got).not.toHaveProperty('bodyTotalChars')
  })
})

const readWikiTail = async (
  scenario: McpWindowFixture,
  slug: string,
  part: { content: string; next?: string },
): Promise<string> => {
  if (Predicate.isNullish(part.next) || !String.isNonEmpty(part.next)) {
    return part.content
  }
  const segment = await tool(
    scenario,
    { name: 'get_wiki_page', args: { slug, maxChars: 40, cursor: part.next } },
    decodeContentPart,
  )
  return part.content + (await readWikiTail(scenario, slug, segment))
}

const makeWiki = async function makeWiki(scenario: McpWindowFixture, content: string): Promise<string> {
  const createdPage = await tool(
    scenario,
    { name: 'create_wiki_page', args: { title: 'Long Doc', content } },
    decodeSlug,
  )
  return createdPage.slug
}

describe('wiki MCP windows', () => {
  const prevApiMax = env.RATE_LIMIT_API_MAX

  beforeAll(() => {
    env.RATE_LIMIT_API_MAX = '1000'
  })

  beforeEach<McpWindowFixture>(async (scenario) => {
    const fixture = await seedProjectFixture()
    scenario.fixture = fixture
  })

  afterAll(() => {
    env.RATE_LIMIT_API_MAX = prevApiMax
  })

  test<McpWindowFixture>('get_wiki_page: windows by maxChars with totalChars/outline, and the cursor reassembles the page', async (scenario) => {
    const content = `# Intro\n${'x'.repeat(50)}\n## Details\n${'y'.repeat(50)}\n`
    const slug = await makeWiki(scenario, content)
    const first = await tool(scenario, { name: 'get_wiki_page', args: { slug, maxChars: 40 } }, decodeWikiOutlineWindow)

    expect(first.content).toHaveLength(40)
    expect(first.totalChars).toBe(content.length)
    expect(first.outline).toStrictEqual(['# Intro', '## Details'])
    expect(first).not.toHaveProperty('revisionId')

    await expect(readWikiTail(scenario, slug, first)).resolves.toBe(content)
  })

  test<McpWindowFixture>('get_wiki_page: contentTruncated is set on a partial window and absent on a whole page', async (scenario) => {
    const slug = await makeWiki(scenario, `# T\n${'q'.repeat(200)}`)
    const part = await tool(scenario, { name: 'get_wiki_page', args: { slug, maxChars: 50 } }, decodeContentTruncated)

    expect(part.contentTruncated).toBe(true)

    const whole = await tool(scenario, { name: 'get_wiki_page', args: { slug } }, decodeRecord)

    expect(whole).not.toHaveProperty('contentTruncated')
  })

  test<McpWindowFixture>('get_wiki_page: default window returns a small page whole', async (scenario) => {
    const slug = await makeWiki(scenario, '# Only\nshort')
    const page = await tool(scenario, { name: 'get_wiki_page', args: { slug } }, decodeWikiPageWindow)

    expect(page.content).toBe('# Only\nshort')
    expect(page.next).toBeUndefined()
    expect(page.totalChars).toBe(12)
  })

  test<McpWindowFixture>('get_wiki_page: section returns just that section; a miss returns the outline', async (scenario) => {
    const slug = await makeWiki(scenario, '# Top\nintro\n## Alpha\nalpha text\n## Beta\nbeta text\n')
    const hit = await tool(scenario, { name: 'get_wiki_page', args: { slug, section: 'alpha' } }, decodeSectionHit)

    expect(hit.content).toBe('## Alpha\nalpha text')

    const miss = await tool(
      scenario,
      {
        name: 'get_wiki_page',
        args: {
          slug,
          section: 'gamma',
        },
      },
      decodeMissingSection,
    )

    expect(miss.sectionFound).toBe(false)
    expect(miss.outline).toStrictEqual(['# Top', '## Alpha', '## Beta'])
    expect(miss).not.toHaveProperty('content')
  })

  test<McpWindowFixture>('get_wiki_page: maxChars is validated and a multi-byte boundary is not split', async (scenario) => {
    const slug = await makeWiki(scenario, '😀'.repeat(10))
    const bad = await call(scenario, 'get_wiki_page', { slug, maxChars: 99_999 })

    expect(bad.result?.isError).toBe(true)

    const segment = await tool(scenario, { name: 'get_wiki_page', args: { slug, maxChars: 3 } }, decodeContentPart)

    expect(segment.content).toBe('😀')
    expect(segment.next).toBe('2')
  })
})
