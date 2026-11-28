import { Schema } from 'effect'
import { describe, test, expect } from 'vite-plus/test'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { authHeaders, toolError } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson, TitleListResponse, SlugResponse, TitleItemsResponse } from './response-json.ts'
import { seedWorkspaceFixture, mcpData, mcpCall, isMcpError } from './wiki-api-fixture.ts'

const WikiTags = Schema.Array(Schema.String).pipe(Schema.mutable)

const WikiFrontmatterResponse = Schema.Struct({ status: Schema.String, tags: WikiTags, type: Schema.String })

/*
 * PROJ-488 (R6): YAML frontmatter parsed and denormalized into wiki_pages columns on
 * write, plus type/tags/status filtering on listWikiPages/searchWiki. REST/MCP parity
 * throughout — each behavior is exercised via both surfaces.
 */
describe('wiki frontmatter metadata (PROJ-488)', () => {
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

  test('covers REST POST /api/wiki parses valid frontmatter into denormalized fields', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: RUNBOOK_CONTENT, title: 'Incident Runbook' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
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
    expect(created).toStrictEqual({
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
  })

  test('covers MCP create_wiki_page parses valid frontmatter into denormalized fields (parity with REST)', async () => {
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
  })

  test('a page with no frontmatter gets empty/null metadata', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'just markdown, no frontmatter', title: 'Plain Page' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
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
  })

  /*
   * PROJ-513: `type` is freeform per the PRD — a value outside the well-known
   * runbook/adr/spec/note set is accepted and stored as-is, not rejected.
   */
  test('covers REST POST /api/wiki accepts a `type` value outside the well-known set (PROJ-513)', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntype: whitepaper\n---\nbody',
        title: 'Freeform Type',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
    const created = await readNativeJson(res, Schema.Struct({ type: Schema.Union([Schema.String, Schema.Null]) }))
    expect(created.type).toBe('whitepaper')
  })

  test('covers MCP create_wiki_page accepts a `type` value outside the well-known set, parity with REST (PROJ-513)', async () => {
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
  })

  /*
   * PROJ-513: the freeform value has to survive the whole round trip — stored on create,
   * then usable as a filter on both list and search, exactly like a well-known one.
   */
  test('filters list/search by a `type` value outside the well-known set (PROJ-513)', async () => {
    const { slug, token, workspaceId } = await seedWorkspaceFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntype: whitepaper\n---\nlatency budget',
        title: 'Freeform Filter Whitepaper',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntype: adr\n---\nlatency budget',
        title: 'Freeform Filter Adr',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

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
  })

  test('rejects an invalid `status` enum value with a structured error', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\nstatus: archived\n---\nbody',
        title: 'Bad Status',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test('rejects malformed YAML in the frontmatter block with a structured error, not a silent drop', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntags: [unterminated\n---\nbody',
        title: 'Bad Yaml',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test('rejects an unrecognized frontmatter key rather than silently ignoring it', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\nstauts: current\n---\nbody',
        title: 'Typo Key',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test('rejects tags with the wrong type (a string instead of an array)', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntags: ops\n---\nbody',
        title: 'Bad Tags',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test("rejects a frontmatter block that isn't a YAML mapping", async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\n- one\n- two\n---\nbody',
        title: 'List Frontmatter',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test("rejects a verified_at that isn't a parseable date", async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\nverified_at: last tuesday\n---\nbody',
        title: 'Bad Verified At',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test('rejects a verified_at that is neither a date nor a number', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\nverified_at: true\n---\nbody',
        title: 'Boolean Verified At',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(400)
  })

  test('accepts a verified_at given as unix seconds', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\nverified_at: 1700000000\n---\nbody',
        title: 'Unix Verified At',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    expect(res.status).toBe(201)
    const created = await readNativeJson(res, Schema.Struct({ verifiedAt: Schema.Number }))
    expect(created.verifiedAt).toBe(1_700_000_000)
  })

  test('update_wiki_page reparses frontmatter when content changes', async () => {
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
  })

  test('update_wiki_page leaves existing frontmatter metadata unchanged when content is omitted', async () => {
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
  })

  test('update_wiki_page rejects invalid frontmatter on a content edit', async () => {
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
  })

  test('covers REST GET /api/wiki filters by type and status', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: RUNBOOK_CONTENT, title: 'Filter Runbook' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntype: adr\nstatus: draft\n---\nbody',
        title: 'Filter Adr',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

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
  })

  test('covers REST GET /api/wiki?tags= filters by any-of tag match', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: '---\ntags: [ops]\n---\nbody', title: 'Tagged Ops' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntags: [frontend]\n---\nbody',
        title: 'Tagged Frontend',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: 'no frontmatter here', title: 'Untagged' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi('http://localhost/api/wiki?tags=ops,frontend', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(res, TitleListResponse)
    expect(results.map((result) => result.title).toSorted()).toStrictEqual(['Tagged Frontend', 'Tagged Ops'])
  })

  test('covers MCP list_wiki_pages filters by tags (any-of), parity with REST', async () => {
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
  })

  test('covers REST GET /api/wiki/search filters by type/status/tags on top of the FTS match', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntype: runbook\nstatus: current\ntags: [deploy]\n---\ndeploy steps',
        title: 'Deploy Runbook',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({
        content: '---\ntype: adr\nstatus: draft\ntags: [deploy]\n---\ndeploy decision',
        title: 'Deploy Adr',
      }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    const res = await fetchNativeApi(
      'http://localhost/api/wiki/search?q=deploy&type=runbook&status=current&tags=deploy',
      {
        headers: authHeaders(token, slug),
      },
    )
    expect(res.status).toBe(200)
    const results = await readNativeJson(res, TitleListResponse)
    expect(results.map((result) => result.title)).toStrictEqual(['Deploy Runbook'])
  })

  test('search results return tags/owners as arrays, same shape as list and get', async () => {
    const { slug, token } = await seedWorkspaceFixture()
    await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: RUNBOOK_CONTENT, title: 'Shape Runbook' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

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
  })

  test('covers MCP search_wiki filters by type, parity with REST', async () => {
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
  })
})
