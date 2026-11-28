import { Schema } from 'effect'
import { expect, describe, test } from 'vite-plus/test'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { authHeaders, toolError } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson, TitleListResponse, SlugResponse, TitleItemsResponse } from './response-json.ts'
import type { WikiCase } from './wiki-api-fixture.ts'
import { postWikiPage, seedWorkspaceFixture, mcpData, mcpCall, isMcpError } from './wiki-api-fixture.ts'

const WikiTags = Schema.Array(Schema.String).pipe(Schema.mutable)

const WikiFrontmatterResponse = Schema.Struct({ status: Schema.String, tags: WikiTags, type: Schema.String })

const RUNBOOK_CONTENT = [
  '---',
  'type: runbook',
  'tags: [ops, oncall]',
  'status: current',
  'verified_at: 2026-01-01',
  'verified_by: alice@example.com',
  'owners: [alice, bob]',
  'verify_interval: 90',
  '---',
  '# Runbook body',
].join('\n')

const frontmatterMetadataCases: WikiCase[] = [
  [
    'covers REST POST /api/wiki parses valid frontmatter into denormalized fields',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage({ content: RUNBOOK_CONTENT, title: 'Incident Runbook' }, authHeaders(token, slug))
      expect(res.status).toBe(201)
      const created = await readNativeJson(
        res,
        Schema.Struct({
          owners: Schema.Array(Schema.String).pipe(Schema.mutable),
          status: Schema.String,
          tags: Schema.Array(Schema.String).pipe(Schema.mutable),
          type: Schema.String,
          verifiedBy: Schema.String,
          verifyInterval: Schema.Number,
        }),
      )
      const { type, tags, status, verifiedBy, owners, verifyInterval } = created
      expect({ type, tags, status, verifiedBy, owners, verifyInterval }).toStrictEqual({
        type: 'runbook',
        tags: ['ops', 'oncall'],
        status: 'current',
        verifiedBy: 'alice@example.com',
        owners: ['alice', 'bob'],
        verifyInterval: 90,
      })

      const getRes = await fetchNativeApi('http://localhost/api/wiki/incident-runbook', {
        headers: authHeaders(token, slug),
      })
      const pageShape = Schema.Struct({
        status: Schema.String,
        tags: Schema.Union([Schema.Array(Schema.String).pipe(Schema.mutable), Schema.String]),
        type: Schema.String,
      })
      const page = await readNativeJson(getRes, pageShape)
      expect(page).toMatchObject({ status: 'current', type: 'runbook' })
      // Tags column comes back through drizzle's JSON mode as a real array on GET.
      expect(page.tags).toStrictEqual(['ops', 'oncall'])
    },
  ],
  [
    'covers MCP create_wiki_page parses valid frontmatter into denormalized fields (parity with REST)',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const result = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { content: RUNBOOK_CONTENT, title: 'Oncall Runbook' }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        WikiFrontmatterResponse,
      )
      expect(result.type).toBe('runbook')
      expect(result.tags).toStrictEqual(['ops', 'oncall'])
      expect(result.status).toBe('current')
    },
  ],
  [
    'a page with no frontmatter gets empty/null metadata',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        { content: 'just markdown, no frontmatter', title: 'Plain Page' },
        authHeaders(token, slug),
      )
      const created = await readNativeJson(
        res,
        Schema.Struct({
          status: Schema.Union([Schema.String, Schema.Null]),
          tags: Schema.Array(Schema.String).pipe(Schema.mutable),
          type: Schema.Union([Schema.String, Schema.Null]),
        }),
      )
      expect(created.type).toBeNull()
      expect(created.tags).toStrictEqual([])
      expect(created.status).toBeNull()
    },
  ],
  /*
   * PROJ-513: `type` is freeform per the PRD — a value outside the well-known
   * runbook/adr/spec/note set is accepted and stored as-is, not rejected.
   */
  [
    'covers REST POST /api/wiki accepts a `type` value outside the well-known set (PROJ-513)',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\ntype: whitepaper\n---\nbody',
          title: 'Freeform Type',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(201)
      const created = await readNativeJson(res, Schema.Struct({ type: Schema.Union([Schema.String, Schema.Null]) }))
      expect(created.type).toBe('whitepaper')
    },
  ],
  [
    'covers MCP create_wiki_page accepts a `type` value outside the well-known set, parity with REST (PROJ-513)',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const created = mcpData(
        await mcpCall(
          workspaceId,
          {
            arguments: { content: '---\ntype: whitepaper\n---\nbody', title: 'Freeform Type Mcp' },
            name: 'create_wiki_page',
          },
          authHeaders(token, slug),
        ),
        Schema.Struct({ type: Schema.Union([Schema.String, Schema.Null]) }),
      )
      expect(created.type).toBe('whitepaper')
    },
  ],
  /*
   * PROJ-513: the freeform value has to survive the whole round trip — stored on create,
   * then usable as a filter on both list and search, exactly like a well-known one.
   */
  [
    'filters list/search by a `type` value outside the well-known set (PROJ-513)',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      await postWikiPage(
        {
          content: '---\ntype: whitepaper\n---\nlatency budget',
          title: 'Freeform Filter Whitepaper',
        },
        authHeaders(token, slug),
      )
      await postWikiPage(
        {
          content: '---\ntype: adr\n---\nlatency budget',
          title: 'Freeform Filter Adr',
        },
        authHeaders(token, slug),
      )

      const listRes = await fetchNativeApi('http://localhost/api/wiki?type=whitepaper', {
        headers: authHeaders(token, slug),
      })
      const listed = await readNativeJson(listRes, TitleListResponse)
      expect(listed.map((resultPage) => resultPage.title)).toStrictEqual(['Freeform Filter Whitepaper'])

      const searchRes = await fetchNativeApi('http://localhost/api/wiki/search?q=latency&type=whitepaper', {
        headers: authHeaders(token, slug),
      })
      const found = await readNativeJson(searchRes, TitleListResponse)
      expect(found.map((resultPage) => resultPage.title)).toStrictEqual(['Freeform Filter Whitepaper'])

      const mcpListed = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { type: 'whitepaper' }, name: 'list_wiki_pages' },
          authHeaders(token, slug),
        ),
        TitleListResponse,
      )
      expect(mcpListed.map((resultPage) => resultPage.title)).toStrictEqual(['Freeform Filter Whitepaper'])
    },
  ],
  [
    'rejects an invalid `status` enum value with a structured error',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\nstatus: archived\n---\nbody',
          title: 'Bad Status',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(400)
    },
  ],
  [
    'rejects malformed YAML in the frontmatter block with a structured error, not a silent drop',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\ntags: [unterminated\n---\nbody',
          title: 'Bad Yaml',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(400)
    },
  ],
  [
    'rejects an unrecognized frontmatter key rather than silently ignoring it',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\nstauts: current\n---\nbody',
          title: 'Typo Key',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(400)
    },
  ],
  [
    'rejects tags with the wrong type (a string instead of an array)',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\ntags: ops\n---\nbody',
          title: 'Bad Tags',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(400)
    },
  ],
  [
    "rejects a frontmatter block that isn't a YAML mapping",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\n- one\n- two\n---\nbody',
          title: 'List Frontmatter',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(400)
    },
  ],
  [
    "rejects a verified_at that isn't a parseable date",
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\nverified_at: last tuesday\n---\nbody',
          title: 'Bad Verified At',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(400)
    },
  ],
  [
    'rejects a verified_at that is neither a date nor a number',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\nverified_at: true\n---\nbody',
          title: 'Boolean Verified At',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(400)
    },
  ],
  [
    'accepts a verified_at given as unix seconds',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      const res = await postWikiPage(
        {
          content: '---\nverified_at: 1700000000\n---\nbody',
          title: 'Unix Verified At',
        },
        authHeaders(token, slug),
      )
      expect(res.status).toBe(201)
      const created = await readNativeJson(res, Schema.Struct({ verifiedAt: Schema.Number }))
      expect(created.verifiedAt).toBe(1_700_000_000)
    },
  ],
  [
    'update_wiki_page reparses frontmatter when content changes',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const created = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { content: RUNBOOK_CONTENT, title: 'Evolving Doc' }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )

      await mcpCall(
        workspaceId,
        {
          arguments: fieldsInOrder([
            ['slug', created.slug],
            ['content', '---\ntype: adr\nstatus: deprecated\n---\nnew body'],
          ]),
          name: 'update_wiki_page',
        },
        authHeaders(token, slug),
      )

      const page = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { slug: created.slug }, name: 'get_wiki_page' },
          authHeaders(token, slug),
        ),
        WikiFrontmatterResponse,
      )
      expect(page.type).toBe('adr')
      expect(page.status).toBe('deprecated')
      expect(page.tags).toStrictEqual([])
    },
  ],
  [
    'update_wiki_page leaves existing frontmatter metadata unchanged when content is omitted',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const created = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { content: RUNBOOK_CONTENT, title: 'Stable Doc' }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )

      await mcpCall(
        workspaceId,
        { arguments: { slug: created.slug, title: 'Stable Doc (renamed title)' }, name: 'update_wiki_page' },
        authHeaders(token, slug),
      )

      const page = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { slug: created.slug }, name: 'get_wiki_page' },
          authHeaders(token, slug),
        ),
        WikiFrontmatterResponse,
      )
      expect(page.type).toBe('runbook')
      expect(page.status).toBe('current')
      expect(page.tags).toStrictEqual(['ops', 'oncall'])
    },
  ],
  [
    'update_wiki_page rejects invalid frontmatter on a content edit',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      const created = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { content: RUNBOOK_CONTENT, title: 'Will Fail Update' }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        SlugResponse,
      )
      const res = await mcpCall(
        workspaceId,
        {
          arguments: fieldsInOrder([
            ['slug', created.slug],
            ['content', '---\nstatus: not-a-real-status\n---\nbody'],
          ]),
          name: 'update_wiki_page',
        },
        authHeaders(token, slug),
      )
      expect(isMcpError(res)).toBe(false)
      expect(toolError(res)?.code).toBe('validation')
    },
  ],
  [
    'covers REST GET /api/wiki filters by type and status',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await postWikiPage({ content: RUNBOOK_CONTENT, title: 'Filter Runbook' }, authHeaders(token, slug))
      await postWikiPage(
        {
          content: '---\ntype: adr\nstatus: draft\n---\nbody',
          title: 'Filter Adr',
        },
        authHeaders(token, slug),
      )

      const byType = await fetchNativeApi('http://localhost/api/wiki?type=adr', {
        headers: authHeaders(token, slug),
      })
      const byTypeResults = await readNativeJson(byType, TitleListResponse)
      expect(byTypeResults.map((resultPage) => resultPage.title)).toStrictEqual(['Filter Adr'])

      const byStatus = await fetchNativeApi('http://localhost/api/wiki?status=current', {
        headers: authHeaders(token, slug),
      })
      const byStatusResults = await readNativeJson(byStatus, TitleListResponse)
      expect(byStatusResults.map((resultPage) => resultPage.title)).toStrictEqual(['Filter Runbook'])
    },
  ],
  [
    'covers REST GET /api/wiki?tags= filters by any-of tag match',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await postWikiPage({ content: '---\ntags: [ops]\n---\nbody', title: 'Tagged Ops' }, authHeaders(token, slug))
      await postWikiPage(
        {
          content: '---\ntags: [frontend]\n---\nbody',
          title: 'Tagged Frontend',
        },
        authHeaders(token, slug),
      )
      await postWikiPage({ content: 'no frontmatter here', title: 'Untagged' }, authHeaders(token, slug))

      const res = await fetchNativeApi('http://localhost/api/wiki?tags=ops,frontend', {
        headers: authHeaders(token, slug),
      })
      const results = await readNativeJson(res, TitleListResponse)
      expect(results.map((result) => result.title).toSorted()).toStrictEqual(['Tagged Frontend', 'Tagged Ops'])
    },
  ],
  [
    'covers MCP list_wiki_pages filters by tags (any-of), parity with REST',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      await mcpCall(
        workspaceId,
        { arguments: { content: '---\ntags: [ops]\n---\nbody', title: 'Mcp Tagged Ops' }, name: 'create_wiki_page' },
        authHeaders(token, slug),
      )
      await mcpCall(
        workspaceId,
        { arguments: { content: 'no frontmatter', title: 'Mcp Untagged' }, name: 'create_wiki_page' },
        authHeaders(token, slug),
      )

      const result = mcpData(
        await mcpCall(workspaceId, { arguments: { tags: ['ops'] }, name: 'list_wiki_pages' }, authHeaders(token, slug)),
        TitleListResponse,
      )
      expect(result.map((resultPage) => resultPage.title)).toStrictEqual(['Mcp Tagged Ops'])
    },
  ],
  [
    'covers REST GET /api/wiki/search filters by type/status/tags on top of the FTS match',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await postWikiPage(
        {
          content: '---\ntype: runbook\nstatus: current\ntags: [deploy]\n---\ndeploy steps',
          title: 'Deploy Runbook',
        },
        authHeaders(token, slug),
      )
      await postWikiPage(
        {
          content: '---\ntype: adr\nstatus: draft\ntags: [deploy]\n---\ndeploy decision',
          title: 'Deploy Adr',
        },
        authHeaders(token, slug),
      )

      const res = await fetchNativeApi(
        'http://localhost/api/wiki/search?q=deploy&type=runbook&status=current&tags=deploy',
        {
          headers: authHeaders(token, slug),
        },
      )
      expect(res.status).toBe(200)
      const results = await readNativeJson(res, TitleListResponse)
      expect(results.map((result) => result.title)).toStrictEqual(['Deploy Runbook'])
    },
  ],
  [
    'search results return tags/owners as arrays, same shape as list and get',
    async (): Promise<void> => {
      const { slug, token } = await seedWorkspaceFixture()
      await postWikiPage({ content: RUNBOOK_CONTENT, title: 'Shape Runbook' }, authHeaders(token, slug))

      const res = await fetchNativeApi('http://localhost/api/wiki/search?q=Runbook', {
        headers: authHeaders(token, slug),
      })
      const resShape = Schema.Array(
        Schema.Struct({
          owners: Schema.Array(Schema.String).pipe(Schema.mutable),
          tags: Schema.Array(Schema.String).pipe(Schema.mutable),
        }),
      ).pipe(Schema.mutable)
      const [hit] = await readNativeJson(res, resShape)
      expect(hit.tags).toStrictEqual(['ops', 'oncall'])
      expect(hit.owners).toStrictEqual(['alice', 'bob'])

      const listRes = await fetchNativeApi('http://localhost/api/wiki?type=runbook', {
        headers: authHeaders(token, slug),
      })
      const listResShape = Schema.Array(
        Schema.Struct({
          owners: Schema.Array(Schema.String).pipe(Schema.mutable),
          tags: Schema.Array(Schema.String).pipe(Schema.mutable),
        }),
      ).pipe(Schema.mutable)
      const [listed] = await readNativeJson(listRes, listResShape)
      expect(hit.tags).toStrictEqual(listed.tags)
      expect(hit.owners).toStrictEqual(listed.owners)
    },
  ],
  [
    'covers MCP search_wiki filters by type, parity with REST',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedWorkspaceFixture()
      await mcpCall(
        workspaceId,
        {
          arguments: { content: '---\ntype: runbook\n---\nwidget steps', title: 'Widget Runbook' },
          name: 'create_wiki_page',
        },
        authHeaders(token, slug),
      )
      await mcpCall(
        workspaceId,
        { arguments: { content: '---\ntype: spec\n---\nwidget spec', title: 'Widget Spec' }, name: 'create_wiki_page' },
        authHeaders(token, slug),
      )

      const result = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { query: 'widget', type: 'spec' }, name: 'search_wiki' },
          authHeaders(token, slug),
        ),
        TitleItemsResponse,
      )
      expect(result.items.map((item) => item.title)).toStrictEqual(['Widget Spec'])
    },
  ],
]

/*
 * PROJ-488 (R6): YAML frontmatter parsed and denormalized into wiki_pages columns on
 * write, plus type/tags/status filtering on listWikiPages/searchWiki. REST/MCP parity
 * throughout — each behavior is exercised via both surfaces.
 */
describe('wiki frontmatter metadata (PROJ-488)', () => {
  test.for(frontmatterMetadataCases)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })
})
