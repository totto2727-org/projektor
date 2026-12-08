import { expect, describe, test } from '@effect/vitest'
import { Schema } from 'effect'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, seedFixture, seedUserToken, seedToken } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson, TitleListResponse, IdAndSlugResponse } from './response-json.ts'
import type { WikiCase, WikiWorkspaceFixture } from './wiki-api-fixture.ts'
import { seedWorkspaceFixture, mcpData, mcpCall } from './wiki-api-fixture.ts'

const TEMPLATE_CONTENT = [
  '---',
  'type: runbook',
  'status: draft',
  'template: true',
  '---',
  '# Runbook: [Title]',
  '',
  '## Steps',
].join('\n')

const seedScenarioFixture = async function seedScenarioFixture(): Promise<
  WikiWorkspaceFixture & { createTemplate: () => Promise<{ id: string; slug: string; isTemplate: boolean }> }
> {
  const { token, slug, workspaceId }: WikiWorkspaceFixture = await seedWorkspaceFixture()

  const createTemplate = async function createTemplate(): Promise<{ id: string; slug: string; isTemplate: boolean }> {
    const res = await fetchNativeApi('http://localhost/api/wiki', {
      body: JSON.stringify({ content: TEMPLATE_CONTENT, title: 'Runbook Template' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })

    expect(res.status).toBe(201)

    return readNativeJson(res, Schema.Struct({ id: Schema.String, isTemplate: Schema.Boolean, slug: Schema.String }))
  }
  return { createTemplate, slug, token, workspaceId }
}

const pageTemplatesCases: WikiCase[] = [
  [
    'covers REST: frontmatter template:true denormalizes into isTemplate on create',
    async (): Promise<void> => {
      const { createTemplate, slug, token } = await seedScenarioFixture()
      const created = await createTemplate()

      expect(created.isTemplate).toBe(true)

      const getRes = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        headers: authHeaders(token, slug),
      })
      const page = await readNativeJson(getRes, Schema.Struct({ is_template: Schema.Boolean }))

      expect(page.is_template).toBe(true)
    },
  ],
  [
    'covers REST: create_wiki_page with templateSlug seeds content and strips template:true',
    async (): Promise<void> => {
      const { createTemplate, slug, token } = await seedScenarioFixture()
      await createTemplate()

      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ templateSlug: 'runbook-template', title: 'Deploy Runbook' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(201)

      const created = await readNativeJson(
        res,
        Schema.Struct({ isTemplate: Schema.Boolean, slug: Schema.String, type: Schema.String }),
      )

      /*
       * The seeded page keeps the template's other frontmatter (type) but is not itself
       * a template — only the `template` key is stripped.
       */
      expect(created).toMatchObject({ isTemplate: false, type: 'runbook' })

      const getRes = await fetchNativeApi(`http://localhost/api/wiki/${created.slug}`, {
        headers: authHeaders(token, slug),
      })
      const page = await readNativeJson(getRes, Schema.Struct({ content: Schema.String, is_template: Schema.Boolean }))

      expect(page.content).toContain('## Steps')
      expect(page.content).not.toContain('template: true')
      expect(page.is_template).toBe(false)
    },
  ],
  [
    'covers MCP: create_wiki_page with templateSlug has parity with REST',
    async (): Promise<void> => {
      const { createTemplate, slug, token, workspaceId } = await seedScenarioFixture()
      await createTemplate()

      const result = mcpData(
        await mcpCall(
          workspaceId,
          { arguments: { templateSlug: 'runbook-template', title: 'MCP Deploy Runbook' }, name: 'create_wiki_page' },
          authHeaders(token, slug),
        ),
        Schema.Struct({ isTemplate: Schema.Boolean, type: Schema.String }),
      )

      expect(result.isTemplate).toBe(false)
      expect(result.type).toBe('runbook')
    },
  ],
  [
    'rejects templateSlug that does not resolve to any page (not a silent blank fallback)',
    async (): Promise<void> => {
      const { slug, token } = await seedScenarioFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ templateSlug: 'does-not-exist', title: 'Orphan Page' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    "rejects templateSlug pointing at a page that isn't flagged template:true",
    async (): Promise<void> => {
      const { slug, token } = await seedScenarioFixture()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: '# Just a page', title: 'Ordinary Page' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ templateSlug: 'ordinary-page', title: 'Bad Seed' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    'rejects content and templateSlug provided together',
    async (): Promise<void> => {
      const { createTemplate, slug, token } = await seedScenarioFixture()
      await createTemplate()

      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({
          content: 'some content',
          templateSlug: 'runbook-template',
          title: 'Ambiguous Page',
        }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    'search_wiki excludes template pages by default',
    async (): Promise<void> => {
      const { createTemplate, slug, token } = await seedScenarioFixture()
      await createTemplate()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: '# Runbook body content', title: 'Runbook For Deploys' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/search?q=Runbook', {
        headers: authHeaders(token, slug),
      })
      const results = await readNativeJson(res, TitleListResponse)

      expect(results.map((result) => result.title)).toContain('Runbook For Deploys')
      expect(results.map((result) => result.title)).not.toContain('Runbook Template')
    },
  ],
  /*
   * PROJ-525: listWikiPages/GET /api/wiki previously had no is_template exclusion,
   * unlike search_wiki and listStaleWikiPages above — so a type=runbook filter listed
   * "Runbook Template" alongside real runbook pages.
   */
  [
    'handles GET /api/wiki excludes template pages by default, matching search_wiki/list_stale_pages',
    async (): Promise<void> => {
      const { createTemplate, slug, token } = await seedScenarioFixture()
      await createTemplate()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: '# Not a template', title: 'Ordinary Runbook' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const defaultRes = await fetchNativeApi('http://localhost/api/wiki', {
        headers: authHeaders(token, slug),
      })
      const defaultResults = await readNativeJson(defaultRes, TitleListResponse)

      expect(defaultResults.map((resultPage) => resultPage.title)).toContain('Ordinary Runbook')
      expect(defaultResults.map((resultPage) => resultPage.title)).not.toContain('Runbook Template')

      const includedRes = await fetchNativeApi('http://localhost/api/wiki?includeTemplates=true', {
        headers: authHeaders(token, slug),
      })
      const includedResults = await readNativeJson(includedRes, TitleListResponse)

      expect(includedResults.map((resultPage) => resultPage.title)).toContain('Runbook Template')
    },
  ],
  [
    'list_stale_pages excludes template pages even with an overdue verify_interval',
    async (): Promise<void> => {
      const { slug, token } = await seedScenarioFixture()
      const overdueTemplateContent = [
        '---',
        'template: true',
        'verify_interval: 30',
        'verified_at: 2020-01-01',
        '---',
        '# Stale-looking template',
      ].join('\n')
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: overdueTemplateContent, title: 'Overdue Template' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/stale-pages', {
        headers: authHeaders(token, slug),
      })
      const results = await readNativeJson(res, TitleListResponse)

      expect(results.map((result) => result.title)).not.toContain('Overdue Template')
    },
  ],
  [
    'covers REST GET /api/wiki/templates lists only template-flagged pages',
    async (): Promise<void> => {
      const { createTemplate, slug, token } = await seedScenarioFixture()
      await createTemplate()
      await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: '# Not a template', title: 'Regular Page' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      const res = await fetchNativeApi('http://localhost/api/wiki/templates', {
        headers: authHeaders(token, slug),
      })

      expect(res.status).toBe(200)

      const results = await readNativeJson(res, TitleListResponse)

      expect(results.map((result) => result.title)).toStrictEqual(['Runbook Template'])
    },
  ],
  [
    "rejects a page slugged 'templates' — it would be shadowed by GET /api/wiki/templates",
    async (): Promise<void> => {
      const { slug, token } = await seedScenarioFixture()
      const res = await fetchNativeApi('http://localhost/api/wiki', {
        body: JSON.stringify({ content: '', slug: 'templates', title: 'Templates' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })

      expect(res.status).toBe(400)
    },
  ],
  [
    'covers MCP list_wiki_templates has parity with REST',
    async (): Promise<void> => {
      const { createTemplate, slug, token, workspaceId } = await seedScenarioFixture()
      await createTemplate()

      const result = mcpData(
        await mcpCall(workspaceId, { name: 'list_wiki_templates' }, authHeaders(token, slug)),
        TitleListResponse,
      )

      expect(result.map((resultPage) => resultPage.title)).toStrictEqual(['Runbook Template'])
    },
  ],
]

/*
 * PROJ-491 (R9): workspace-level page templates — `template: true` frontmatter,
 * create_wiki_page's templateSlug, and the list_wiki_templates picker. REST/MCP parity
 * throughout, same as the other frontmatter-driven features above.
 */
describe('wiki page templates (PROJ-491)', () => {
  test.for(pageTemplatesCases)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})

/*
 * PROJ-491 (R9): createWorkspace seeds the three built-in templates under a "Templates"
 * parent page — exercised against the real service (not the seedWorkspace test helper,
 * which bypasses createWorkspace entirely) so this only runs where it matters.
 */
describe('wiki built-in template seeding on workspace creation (PROJ-491)', () => {
  test('seeds a Templates parent page plus runbook/adr/spec templates', async () => {
    const fixture = await seedFixture({ role: 'owner' })
    const ownerHeaders = authHeaders(await seedUserToken(fixture.user.id), fixture.workspace.slug)
    const uuid = await runTestEffect(fixtureUuid)
    const newSlug = `seed-test-${uuid.slice(0, 8)}`

    const created = mcpData(
      await mcpCall(
        fixture.workspace.id,
        { arguments: { name: 'Seed Test', slug: newSlug }, name: 'create_workspace' },
        ownerHeaders,
      ),
      IdAndSlugResponse,
    )

    const newToken = await seedToken(created.id, fixture.user.id)
    const newHeaders = authHeaders(newToken, created.slug)

    const listRes = await fetchNativeApi('http://localhost/api/wiki/templates', {
      headers: newHeaders,
    })

    expect(listRes.status).toBe(200)

    const templatesShape = Schema.Array(
      Schema.Struct({ title: Schema.String, type: Schema.optional(Schema.String) }),
    ).pipe(Schema.mutable)
    const templates = await readNativeJson(listRes, templatesShape)

    expect(templates.map((template) => template.title).toSorted()).toStrictEqual([
      'ADR Template',
      'Runbook Template',
      'Spec Template',
    ])

    const treeRes = await fetchNativeApi('http://localhost/api/wiki/tree', { headers: newHeaders })
    const treeShape = Schema.Array(
      Schema.Struct({
        children: Schema.Array(Schema.Unknown).pipe(Schema.mutable),
        slug: Schema.String,
        title: Schema.String,
      }),
    ).pipe(Schema.mutable)
    const tree = await readNativeJson(treeRes, treeShape)
    const templatesNode = tree.find((node) => node.title === 'Templates')

    expect(templatesNode?.children.length).toBe(3)

    /*
     * The seeded parent must stay reachable by slug: GET /api/wiki/templates is the
     * template-list endpoint, so a parent slugged "templates" would be shadowed by it
     * and the page would never render.
     */
    const parentRes = await fetchNativeApi(`http://localhost/api/wiki/${templatesNode?.slug}`, {
      headers: newHeaders,
    })

    expect(parentRes.status).toBe(200)
    await expect(readNativeJson(parentRes, Schema.Struct({ title: Schema.String }))).resolves.toHaveProperty(
      'title',
      'Templates',
    )
  })

  /*
   * PROJ-522: the seeded "Templates" parent is a real, non-template, browsable page —
   * unlike the three template pages under it (deliberately search-excluded) it needs a
   * wiki_fts mirror row like every other write path maintains, or it's invisible to
   * search_wiki until someone happens to edit it.
   */
  test('the seeded Templates parent page is findable via search_wiki', async () => {
    const fixture = await seedFixture({ role: 'owner' })
    const ownerHeaders = authHeaders(await seedUserToken(fixture.user.id), fixture.workspace.slug)
    const uuid = await runTestEffect(fixtureUuid)
    const newSlug = `seed-fts-test-${uuid.slice(0, 8)}`

    const created = mcpData(
      await mcpCall(
        fixture.workspace.id,
        { arguments: { name: 'Seed FTS Test', slug: newSlug }, name: 'create_workspace' },
        ownerHeaders,
      ),
      IdAndSlugResponse,
    )
    const newToken = await seedToken(created.id, fixture.user.id)
    const newHeaders = authHeaders(newToken, created.slug)

    const searchRes = await fetchNativeApi('http://localhost/api/wiki/search?q=Templates', {
      headers: newHeaders,
    })

    expect(searchRes.status).toBe(200)

    const results = await readNativeJson(searchRes, TitleListResponse)

    expect(results.map((result) => result.title)).toContain('Templates')
  })
})
