import { Schema, Predicate } from 'effect'
import { expect, describe, test } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedWorkspaceRoles, toolError } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody, fetchNativeApi } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import {
  readNativeJson,
  IdAndSlugResponse,
  JsonListResponse,
  IdListResponse,
  TitleListResponse,
  SlugResponse,
} from './response-json.ts'
import {
  readWikiBaseRevision,
  seedWorkspaceFixture,
  resetRateLimitAndMcpCall,
  resetRateLimitAndFetch,
  mcpData,
  isMcpError,
} from './wiki-api-fixture.ts'
import type { WikiWorkspaceFixture } from './wiki-api-fixture.ts'

const FieldMessages = Schema.Array(Schema.String).pipe(Schema.mutable)

const FieldMessagesList = Schema.Array(Schema.String)

const patchWithoutRevision = function patchWithoutRevision(
  headers: Record<string, string>,
  operation: { op: string } & Record<string, unknown>,
): RequestInit {
  // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
  return requestOptionsWithBody('PATCH', headers, JSON.stringify({ ...operation, baseRevisionId: null }))
}

const seedWikiPatchFixture = async function seedWikiPatchFixture(): Promise<
  WikiWorkspaceFixture & {
    createPage: (pageSlug: string, title: string, content: string) => Promise<{ id: string; slug: string }>
    getPage: (pageSlug: string) => Promise<{ content: string }>
    mcp: <T>(name: string, args: unknown) => Promise<JsonRpcError | JsonRpcResult<T>>
    req: (url: string, opts?: RequestInit) => Promise<Response>
  }
> {
  const { token, slug, workspaceId } = await seedWorkspaceFixture()

  // Same rate-limit escape hatch as the PROJ-484 describe block above.
  const mcp = async function mcp<T>(name: string, args: unknown): Promise<JsonRpcError | JsonRpcResult<T>> {
    return resetRateLimitAndMcpCall<T>({ workspaceId, token, slug }, { arguments: args, name })
  }

  const createPage = async function createPage(
    pageSlug: string,
    title: string,
    content: string,
  ): Promise<{ id: string; slug: string }> {
    const res = await resetRateLimitAndFetch(
      'http://localhost/api/wiki',
      requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ content, slug: pageSlug, title })),
    )
    expect(res.status).toBe(201)
    return readNativeJson(res, IdAndSlugResponse)
  }

  const getPage = async function getPage(pageSlug: string): Promise<{ content: string }> {
    const res = await resetRateLimitAndFetch(`http://localhost/api/wiki/${pageSlug}`, {
      headers: authHeaders(token, slug),
    })
    return readNativeJson(res, Schema.Struct({ content: Schema.String }))
  }

  return { createPage, getPage, mcp, req: resetRateLimitAndFetch, slug, token, workspaceId }
}

/*
 * PROJ-490: section-addressed patch operations (R8). Disjoint-section writes must
 * never conflict — that's the headline behavior a naive whole-page baseRevisionId
 * check would break.
 */
describe('wiki patch operations (PROJ-490)', () => {
  const TWO_SECTIONS = '## Alpha\nAlpha body.\n\n## Beta\nBeta body.\n'

  test('covers REST: append_to_section adds text at the end of the target section only', async () => {
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-append', 'Patch Append', TWO_SECTIONS)
    const res = await req(
      'http://localhost/api/wiki/patch-append',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'append_to_section',
        heading: 'Alpha',
        text: 'Extra alpha line.',
      }),
    )
    expect(res.status).toBe(200)
    const page = await getPage('patch-append')
    expect(page.content).toContain('Alpha body.\n\nExtra alpha line.')
    expect(page.content).toContain('## Beta\nBeta body.')
  })

  test('covers REST: replace_section replaces the section body, keeping the heading', async () => {
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-replace', 'Patch Replace', TWO_SECTIONS)
    const res = await req(
      'http://localhost/api/wiki/patch-replace',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'replace_section',
        heading: 'Alpha',
        text: 'Replaced alpha body.',
      }),
    )
    expect(res.status).toBe(200)
    const page = await getPage('patch-replace')
    expect(page.content).toContain('## Alpha\nReplaced alpha body.')
    expect(page.content).not.toContain('Alpha body.\n')
    expect(page.content).toContain('## Beta\nBeta body.')
  })

  test('covers REST: insert_after_heading inserts content directly under the heading, before the existing body', async () => {
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-insert', 'Patch Insert', TWO_SECTIONS)
    const res = await req(
      'http://localhost/api/wiki/patch-insert',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'insert_after_heading',
        heading: 'Alpha',
        text: 'Inserted line.',
      }),
    )
    expect(res.status).toBe(200)
    const page = await getPage('patch-insert')
    const inserted = page.content.indexOf('Inserted line.')
    const body = page.content.indexOf('Alpha body.')
    expect(inserted).toBeGreaterThan(-1)
    expect(inserted).toBeLessThan(body)
  })

  test('covers REST: append_to_page appends at the very end regardless of section structure', async () => {
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-append-page', 'Patch Append Page', TWO_SECTIONS)
    const res = await req(
      'http://localhost/api/wiki/patch-append-page',
      patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_page', text: '## Gamma\nGamma body.' }),
    )
    expect(res.status).toBe(200)
    const page = await getPage('patch-append-page')
    expect(page.content.trim().endsWith('## Gamma\nGamma body.')).toBe(true)
  })

  test('covers REST: patch creates a revision, restorable via list_wiki_revisions', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-revision', 'Patch Revision', TWO_SECTIONS)
    await req(
      'http://localhost/api/wiki/patch-revision',
      requestOptionsWithBody(
        'PATCH',
        authHeaders(token, slug),
        JSON.stringify({
          op: 'append_to_section',
          heading: 'Alpha',
          text: 'More alpha.',
          // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
          baseRevisionId: null,
          summary: 'added alpha detail',
        }),
      ),
    )
    const revRes = await req('http://localhost/api/wiki/patch-revision/revisions', {
      headers: authHeaders(token, slug),
    })
    const revisionsShape = Schema.Array(
      Schema.Struct({ id: Schema.String, summary: Schema.Union([Schema.String, Schema.Null]) }),
    ).pipe(Schema.mutable)
    const revisions = await readNativeJson(revRes, revisionsShape)
    expect(revisions).toHaveLength(1)
    expect(revisions[0].summary).toBe('added alpha detail')

    const snapshotRes = await req(`http://localhost/api/wiki/patch-revision/revisions/${revisions[0].id}`, {
      headers: authHeaders(token, slug),
    })
    const snapshot = await readNativeJson(snapshotRes, Schema.Struct({ content: Schema.String }))
    expect(snapshot.content).toBe(TWO_SECTIONS)
  })

  test('covers REST: unknown heading is rejected with a structured error listing current headings', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-missing-heading', 'Patch Missing Heading', TWO_SECTIONS)
    const res = await req(
      'http://localhost/api/wiki/patch-missing-heading',
      patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'Gamma', text: 'x' }),
    )
    expect(res.status).toBe(404)
    const body = await readNativeJson(res, Schema.Struct({ currentHeadings: FieldMessages, error: Schema.String }))
    expect(body.currentHeadings).toStrictEqual(['Alpha', 'Beta'])
  })

  test('covers REST: disjoint-section writes never conflict — two patches vs. a stale baseRevisionId both succeed', async () => {
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-disjoint', 'Patch Disjoint', TWO_SECTIONS)
    const revRes = await req('http://localhost/api/wiki/patch-disjoint/revisions', {
      headers: authHeaders(token, slug),
    })
    // No revisions yet (page just created) — base is null.
    await expect(readNativeJson(revRes, JsonListResponse)).resolves.toHaveLength(0)

    // Agent A patches Alpha.
    const resA = await req(
      'http://localhost/api/wiki/patch-disjoint',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'append_to_section',
        heading: 'Alpha',
        text: 'From agent A.',
      }),
    )
    expect(resA.status).toBe(200)

    /*
     * Agent B still holds the same stale baseRevisionId (null — pre-A's edit) but
     * targets the disjoint Beta section. This must succeed, not conflict, even
     * though the page's overall revision has advanced since A's write.
     */
    const resB = await req(
      'http://localhost/api/wiki/patch-disjoint',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'append_to_section',
        heading: 'Beta',
        text: 'From agent B.',
      }),
    )
    expect(resB.status).toBe(200)

    const page = await getPage('patch-disjoint')
    expect(page.content).toContain('Alpha body.\n\nFrom agent A.')
    expect(page.content).toContain('Beta body.\n\nFrom agent B.')
  })

  test('covers REST: a same-section conflict is rejected with a structured diff', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-conflict', 'Patch Conflict', TWO_SECTIONS)

    // Agent A patches Alpha from the null base.
    await req(
      'http://localhost/api/wiki/patch-conflict',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'append_to_section',
        heading: 'Alpha',
        text: 'From agent A.',
      }),
    )

    /*
     * Agent B still holds the stale null base but targets the SAME Alpha section —
     * this must conflict.
     */
    const res = await req(
      'http://localhost/api/wiki/patch-conflict',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'append_to_section',
        heading: 'Alpha',
        text: 'From agent B.',
      }),
    )
    expect(res.status).toBe(409)
    const body = await readNativeJson(
      res,
      Schema.Struct({ currentRevisionId: Schema.String, diff: Schema.String, error: Schema.String }),
    )
    expect(body.currentRevisionId).toSatisfy(Predicate.isString)
    expect(body.diff).toContain('From agent A.')
  })

  test('covers REST: a section deleted since baseRevisionId surfaces as a not-found error, not a silent conflict', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-deleted-section', 'Patch Deleted Section', TWO_SECTIONS)
    const revRes = await req('http://localhost/api/wiki/patch-deleted-section/revisions', {
      headers: authHeaders(token, slug),
    })
    await expect(readNativeJson(revRes, JsonListResponse)).resolves.toHaveLength(0)

    // Someone replaces the whole page, removing the Beta heading entirely.
    await req(
      'http://localhost/api/wiki/patch-deleted-section',
      requestOptionsWithBody('PUT', authHeaders(token, slug), JSON.stringify({ content: '## Alpha\nAlpha body.\n' })),
    )

    const res = await req(
      'http://localhost/api/wiki/patch-deleted-section',
      patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'Beta', text: 'x' }),
    )
    expect(res.status).toBe(404)
    const body = await readNativeJson(res, Schema.Struct({ currentHeadings: FieldMessages }))
    expect(body.currentHeadings).toStrictEqual(['Alpha'])
  })

  test('covers REST: patch preserves existing YAML frontmatter untouched', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    const content = '---\ntype: runbook\nstatus: current\n---\n\n## Alpha\nAlpha body.\n'
    await createPage('patch-frontmatter', 'Patch Frontmatter', content)
    const res = await req(
      'http://localhost/api/wiki/patch-frontmatter',
      patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'Alpha', text: 'More.' }),
    )
    expect(res.status).toBe(200)
    const getRes = await req('http://localhost/api/wiki/patch-frontmatter', {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(
      getRes,
      Schema.Struct({ content: Schema.String, status: Schema.String, type: Schema.String }),
    )
    expect(page.content).toContain('type: runbook')
    expect(page.type).toBe('runbook')
    expect(page.status).toBe('current')
  })

  test('covers REST: viewer role cannot patch a workspace-level page', async () => {
    await seedWikiPatchFixture()
    const roles = await seedWorkspaceRoles()
    await resetRateLimits()
    const createRes = await fetchNativeApi(
      'http://localhost/api/wiki',
      requestOptionsWithBody(
        'POST',
        authHeaders(roles.owner.token, roles.workspace.slug),
        JSON.stringify({ content: TWO_SECTIONS, slug: 'patch-viewer', title: 'Patch Viewer' }),
      ),
    )
    expect(createRes.status).toBe(201)

    await resetRateLimits()
    const res = await fetchNativeApi(
      'http://localhost/api/wiki/patch-viewer',
      requestOptionsWithBody(
        'PATCH',
        authHeaders(roles.viewer.token, roles.workspace.slug),
        JSON.stringify({
          // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
          baseRevisionId: null,
          heading: 'Alpha',
          op: 'append_to_section',
          text: 'x',
        }),
      ),
    )
    expect(res.status).toBe(403)
  })

  test("covers REST: baseRevisionId that doesn't belong to the page is rejected with a validation error", async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-garbage-base', 'Patch Garbage Base', TWO_SECTIONS)
    const unknownRevisionId = await runTestEffect(fixtureUuid)
    const res = await req(
      'http://localhost/api/wiki/patch-garbage-base',
      requestOptionsWithBody(
        'PATCH',
        authHeaders(token, slug),
        JSON.stringify({
          op: 'append_to_section',
          heading: 'Alpha',
          text: 'x',
          baseRevisionId: unknownRevisionId,
        }),
      ),
    )
    expect(res.status).toBe(400)
  })

  /*
   * PROJ-524: append_to_page skips the *conflict* check for baseRevisionId (append is
   * commutative), but still must validate the id belongs to the page — same as the
   * section-addressed ops above — so a caller confused about which page it's targeting
   * gets a signal instead of silent acceptance.
   */
  test("covers REST: append_to_page rejects a baseRevisionId that doesn't belong to the page", async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-append-garbage-base', 'Patch Append Garbage Base', TWO_SECTIONS)
    const unknownRevisionId = await runTestEffect(fixtureUuid)
    const res = await req(
      'http://localhost/api/wiki/patch-append-garbage-base',
      requestOptionsWithBody(
        'PATCH',
        authHeaders(token, slug),
        JSON.stringify({ op: 'append_to_page', text: 'Gamma body.', baseRevisionId: unknownRevisionId }),
      ),
    )
    expect(res.status).toBe(400)
  })

  test('covers REST: append_to_page accepts a stale baseRevisionId belonging to the page (staleness ignored here)', async () => {
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-append-stale-base', 'Patch Append Stale Base', TWO_SECTIONS)
    const firstRes = await req(
      'http://localhost/api/wiki/patch-append-stale-base',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'append_to_section',
        heading: 'Alpha',
        text: 'First edit.',
      }),
    )
    expect(firstRes.status).toBe(200)
    const revisionsResponse = await req('http://localhost/api/wiki/patch-append-stale-base/revisions', {
      headers: authHeaders(token, slug),
    })
    const revisions = await readNativeJson(revisionsResponse, IdListResponse)

    const res = await req(
      'http://localhost/api/wiki/patch-append-stale-base',
      requestOptionsWithBody(
        'PATCH',
        authHeaders(token, slug),
        JSON.stringify({ op: 'append_to_page', text: 'Appended after stale base.', baseRevisionId: revisions[0].id }),
      ),
    )
    expect(res.status).toBe(200)
    const page = await getPage('patch-append-stale-base')
    expect(page.content.trim().endsWith('Appended after stale base.')).toBe(true)
  })

  test('covers REST: set_frontmatter adds a frontmatter block to a page that had none', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-frontmatter-new', 'Patch Frontmatter New', TWO_SECTIONS)
    const res = await req(
      'http://localhost/api/wiki/patch-frontmatter-new',
      patchWithoutRevision(authHeaders(token, slug), { op: 'set_frontmatter', values: { status: 'current' } }),
    )
    expect(res.status).toBe(200)
    const pageResponse = await req('http://localhost/api/wiki/patch-frontmatter-new', {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(pageResponse, Schema.Struct({ content: Schema.String, status: Schema.String }))
    expect(page.status).toBe('current')
    expect(page.content).toMatch(/^---\nstatus: current\n---\n/u)
    expect(page.content).toContain(TWO_SECTIONS.trim())
  })

  test('covers REST: set_frontmatter preserves other existing frontmatter keys', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage(
      'patch-frontmatter-preserve',
      'Patch Frontmatter Preserve',
      `---\ntype: runbook\ntags:\n  - ops\nstatus: draft\n---\n${TWO_SECTIONS}`,
    )
    const res = await req(
      'http://localhost/api/wiki/patch-frontmatter-preserve',
      patchWithoutRevision(authHeaders(token, slug), { op: 'set_frontmatter', values: { status: 'deprecated' } }),
    )
    expect(res.status).toBe(200)
    const pageResponse = await req('http://localhost/api/wiki/patch-frontmatter-preserve', {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(
      pageResponse,
      Schema.Struct({
        status: Schema.String,
        tags: FieldMessages,
        type: Schema.String,
      }),
    )
    expect(page.status).toBe('deprecated')
    expect(page.type).toBe('runbook')
    expect(page.tags).toStrictEqual(['ops'])
  })

  test('covers REST: set_frontmatter with a null value removes that key', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage(
      'patch-frontmatter-remove',
      'Patch Frontmatter Remove',
      `---\ntype: runbook\nstatus: draft\n---\n${TWO_SECTIONS}`,
    )
    const res = await req(
      'http://localhost/api/wiki/patch-frontmatter-remove',
      // oxlint-disable-next-line unicorn/no-null -- An explicit JSON null clears the frontmatter type.
      patchWithoutRevision(authHeaders(token, slug), { op: 'set_frontmatter', values: { type: null } }),
    )
    expect(res.status).toBe(200)
    const pageResponse = await req('http://localhost/api/wiki/patch-frontmatter-remove', {
      headers: authHeaders(token, slug),
    })
    const page = await readNativeJson(pageResponse, ApiResults.apiGetWikiPage)
    expect(page.type).toBeNull()
    expect(page.status).toBe('draft')
  })

  test('covers REST: set_frontmatter rejects an invalid value with a structured validation error', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-frontmatter-invalid', 'Patch Frontmatter Invalid', TWO_SECTIONS)
    const res = await req(
      'http://localhost/api/wiki/patch-frontmatter-invalid',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'set_frontmatter',
        values: { status: 'not-a-real-status' },
      }),
    )
    expect(res.status).toBe(400)
    const bodyShape = Schema.Struct({
      error: Schema.Struct({
        fieldErrors: Schema.Struct({ values: FieldMessagesList }),
      }),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.error.fieldErrors.values.length).toBeGreaterThan(0)
  })

  test('covers REST: set_frontmatter rejects an empty values map', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-frontmatter-empty', 'Patch Frontmatter Empty', TWO_SECTIONS)
    const res = await req(
      'http://localhost/api/wiki/patch-frontmatter-empty',
      patchWithoutRevision(authHeaders(token, slug), { op: 'set_frontmatter', values: {} }),
    )
    expect(res.status).toBe(400)
  })

  test('covers REST: set_frontmatter flips status to deprecated in one call and search demotes it', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-frontmatter-demote', 'Patch Frontmatter Demote', `${TWO_SECTIONS}\nuniquedemotekeyword`)
    await req(
      'http://localhost/api/wiki/patch-frontmatter-demote',
      patchWithoutRevision(authHeaders(token, slug), { op: 'set_frontmatter', values: { status: 'deprecated' } }),
    )
    await createPage('patch-frontmatter-current', 'Patch Frontmatter Current', 'uniquedemotekeyword')

    const searchRes = await req('http://localhost/api/wiki/search?q=uniquedemotekeyword', {
      headers: authHeaders(token, slug),
    })
    const results = await readNativeJson(searchRes, TitleListResponse)
    expect(results.map((result) => result.title)).toStrictEqual([
      'Patch Frontmatter Current',
      'Patch Frontmatter Demote',
    ])
  })

  test('covers REST: set_frontmatter accepts a stale baseRevisionId belonging to the page', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-frontmatter-stale-base', 'Patch Frontmatter Stale Base', TWO_SECTIONS)
    await req(
      'http://localhost/api/wiki/patch-frontmatter-stale-base',
      patchWithoutRevision(authHeaders(token, slug), {
        op: 'append_to_section',
        heading: 'Alpha',
        text: 'First edit.',
      }),
    )
    const revisionsResponse = await req('http://localhost/api/wiki/patch-frontmatter-stale-base/revisions', {
      headers: authHeaders(token, slug),
    })
    const revisions = await readNativeJson(revisionsResponse, IdListResponse)

    const res = await req(
      'http://localhost/api/wiki/patch-frontmatter-stale-base',
      requestOptionsWithBody(
        'PATCH',
        authHeaders(token, slug),
        JSON.stringify({ op: 'set_frontmatter', values: { status: 'current' }, baseRevisionId: revisions[0].id }),
      ),
    )
    expect(res.status).toBe(200)
  })

  test("covers REST: set_frontmatter rejects a baseRevisionId that doesn't belong to the page", async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-frontmatter-garbage-base', 'Patch Frontmatter Garbage Base', TWO_SECTIONS)
    const unknownRevisionId = await runTestEffect(fixtureUuid)
    const res = await req(
      'http://localhost/api/wiki/patch-frontmatter-garbage-base',
      requestOptionsWithBody(
        'PATCH',
        authHeaders(token, slug),
        JSON.stringify({
          op: 'set_frontmatter',
          values: { status: 'current' },
          baseRevisionId: unknownRevisionId,
        }),
      ),
    )
    expect(res.status).toBe(400)
  })

  test('covers MCP: set_frontmatter parity — sets a key, preserves others, over MCP', async () => {
    const { mcp } = await seedWikiPatchFixture()
    const created = mcpData(
      await mcp(
        'create_wiki_page',
        fieldsInOrder([
          ['title', 'MCP Frontmatter Doc'],
          ['content', `---\ntype: runbook\n---\n${TWO_SECTIONS}`],
        ]),
      ),
      SlugResponse,
    )

    const ok = await mcp(
      'patch_wiki_page',
      fieldsInOrder([
        ['slug', created.slug],
        ['op', 'set_frontmatter'],
        ['values', { status: 'deprecated' }],
        // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
        ['baseRevisionId', null],
      ]),
    )
    expect(isMcpError(ok)).toBe(false)

    const invalid = await mcp(
      'patch_wiki_page',
      fieldsInOrder([
        ['slug', created.slug],
        ['op', 'set_frontmatter'],
        ['values', { status: 'not-a-real-status' }],
        // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
        ['baseRevisionId', null],
      ]),
    )
    expect(isMcpError(invalid)).toBe(false)
    expect(toolError(invalid)?.code).toBe('validation')

    const page = mcpData(
      await mcp('get_wiki_page', { slug: created.slug }),
      Schema.Struct({ status: Schema.String, type: Schema.String }),
    )
    expect(page.type).toBe('runbook')
    expect(page.status).toBe('deprecated')
  })

  test("covers MCP: patch_wiki_page parity — disjoint sections don't conflict, same section does", async () => {
    const { mcp } = await seedWikiPatchFixture()
    const created = mcpData(
      await mcp('create_wiki_page', { title: 'MCP Patch Doc', content: TWO_SECTIONS }),
      SlugResponse,
    )

    const okA = await mcp('patch_wiki_page', {
      slug: created.slug,
      op: 'append_to_section',
      heading: 'Alpha',
      text: 'From MCP agent A.',
      // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
      baseRevisionId: null,
    })
    expect(isMcpError(okA)).toBe(false)

    const okB = await mcp('patch_wiki_page', {
      slug: created.slug,
      op: 'append_to_section',
      heading: 'Beta',
      text: 'From MCP agent B.',
      // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
      baseRevisionId: null,
    })
    expect(isMcpError(okB)).toBe(false)

    const conflict = await mcp('patch_wiki_page', {
      slug: created.slug,
      op: 'append_to_section',
      heading: 'Alpha',
      text: 'From MCP agent C.',
      // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
      baseRevisionId: null,
    })
    const conflictError = toolError(conflict)
    expect({
      protocolError: isMcpError(conflict),
      code: conflictError?.code,
      hasRevision: Predicate.isString(conflictError?.details?.currentRevisionId),
    }).toStrictEqual({ protocolError: false, code: 'conflict', hasRevision: true })

    const missingHeading = await mcp('patch_wiki_page', {
      slug: created.slug,
      op: 'replace_section',
      heading: 'Nope',
      text: 'x',
      // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
      baseRevisionId: null,
    })
    const missingErr = toolError(missingHeading)
    expect({
      protocolError: isMcpError(missingHeading),
      code: missingErr?.code,
      currentHeadings: missingErr?.details?.currentHeadings,
    }).toStrictEqual({ protocolError: false, code: 'not_found', currentHeadings: ['Alpha', 'Beta'] })
  })

  /*
   * PROJ-523: the sibling ambiguous-heading case is a ValidationError, not a
   * NotFoundError — before PROJ-508's error.data plumbing it collapsed to a bare
   * "Invalid params" over MCP, dropping the duplicate-heading detail REST callers
   * got via body.error.formErrors. Twin of the REST test below.
   */
  test('covers MCP: patch_wiki_page rejects an ambiguous heading with formErrors as the tool error message', async () => {
    const { mcp } = await seedWikiPatchFixture()
    const created = mcpData(
      await mcp(
        'create_wiki_page',
        fieldsInOrder([
          ['title', 'MCP Patch Ambiguous'],
          ['content', '# Notes\nOne.\n\n## Other\nx\n\n## Notes\nTwo.\n'],
        ]),
      ),
      SlugResponse,
    )

    const result = await mcp(
      'patch_wiki_page',
      fieldsInOrder([
        ['slug', created.slug],
        ['op', 'replace_section'],
        ['heading', 'Notes'],
        ['text', 'Replaced.'],
        // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
        ['baseRevisionId', null],
      ]),
    )
    expect(isMcpError(result)).toBe(false)
    const err = toolError(result)
    expect(err?.code).toBe('validation')
    expect(err?.message).toContain('ambiguous')
    expect(err?.fields?.heading).toStrictEqual(['h1', 'h2'])
  })

  /*
   * PROJ-490: `#` lines only start a section in ordinary block context. A shell
   * comment in a fenced code block is the most common line in a runbook — treating
   * it as a heading would end the enclosing section mid-fence and a replace would
   * eat the opening fence, leaving an orphaned closing one.
   */
  test('covers REST: a `#` line inside a fenced code block is not a heading', async () => {
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    const content = '## Setup\n\n```bash\n# install deps\npnpm i\n```\n\n## Usage\nUse it.\n'
    await createPage('patch-fenced', 'Patch Fenced', content)

    const missing = await req(
      'http://localhost/api/wiki/patch-fenced',
      patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'install deps', text: 'x' }),
    )
    const body = await readNativeJson(missing, Schema.Struct({ currentHeadings: FieldMessages }))
    expect({ status: missing.status, currentHeadings: body.currentHeadings }).toStrictEqual({
      status: 404,
      currentHeadings: ['Setup', 'Usage'],
    })

    const res = await req(
      'http://localhost/api/wiki/patch-fenced',
      patchWithoutRevision(authHeaders(token, slug), { op: 'replace_section', heading: 'Setup', text: 'Replaced.' }),
    )
    expect(res.status).toBe(200)
    const page = await getPage('patch-fenced')
    /*
     * The whole fenced block belonged to Setup, so it goes with the replaced body —
     * intact, not shredded into an orphan closing fence.
     */
    expect(page.content).not.toMatch(/pnpm i|```/u)
    expect(page.content).toContain('## Setup\nReplaced.')
    expect(page.content).toContain('## Usage\nUse it.')
  })

  test('covers REST: a `#` line inside the YAML frontmatter block is not a heading', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    const content = '---\ntype: runbook\n# a yaml comment\nstatus: current\n---\n\n## Alpha\nAlpha body.\n'
    await createPage('patch-fm-comment', 'Patch FM Comment', content)
    const res = await req(
      'http://localhost/api/wiki/patch-fm-comment',
      patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'a yaml comment', text: 'x' }),
    )
    expect(res.status).toBe(404)
    const body = await readNativeJson(res, Schema.Struct({ currentHeadings: FieldMessages }))
    expect(body.currentHeadings).toStrictEqual(['Alpha'])
  })

  test('covers REST: a heading appearing twice is rejected as ambiguous rather than silently patching the first', async () => {
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    const content = '# Notes\nOne.\n\n## Other\nx\n\n## Notes\nTwo.\n'
    await createPage('patch-ambiguous', 'Patch Ambiguous', content)
    const res = await req(
      'http://localhost/api/wiki/patch-ambiguous',
      patchWithoutRevision(authHeaders(token, slug), { op: 'replace_section', heading: 'Notes', text: 'Replaced.' }),
    )
    expect(res.status).toBe(400)
    const bodyShape = Schema.Struct({
      error: Schema.Struct({
        fieldErrors: Schema.Record(Schema.String, FieldMessages),
        formErrors: FieldMessages,
      }),
    })
    const body = await readNativeJson(res, bodyShape)
    expect(body.error.formErrors.join(' ')).toContain('ambiguous')
    expect(body.error.fieldErrors.heading).toStrictEqual(['h1', 'h2'])
    // Nothing was written.
    const result = await getPage('patch-ambiguous')
    expect(result.content).toBe(content)
  })

  test('covers REST: repeated insert_after_heading does not accumulate blank lines', async () => {
    expect.hasAssertions()
    const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
    await createPage('patch-blanklines', 'Patch Blank Lines', TWO_SECTIONS)
    await runInOrder(['First.', 'Second.'], async (text): Promise<void> => {
      const baseRevisionId = await readWikiBaseRevision('patch-blanklines', authHeaders(token, slug))
      const res = await req(
        'http://localhost/api/wiki/patch-blanklines',
        requestOptionsWithBody(
          'PATCH',
          authHeaders(token, slug),
          JSON.stringify({
            op: 'insert_after_heading',
            heading: 'Alpha',
            text,
            baseRevisionId,
          }),
        ),
      )
      expect(res.status).toBe(200)
    })
    const page = await getPage('patch-blanklines')
    expect(page.content).not.toContain('\n\n\n')
    expect(page.content).toContain('## Alpha\nSecond.\n\nFirst.\n\nAlpha body.')
  })

  test('covers REST: patch does not stamp verified_at as a side effect', async () => {
    const { createPage, req, slug, token } = await seedWikiPatchFixture()
    const content = '---\ntype: runbook\n---\n\n## Alpha\nAlpha body.\n'
    await createPage('patch-no-verify', 'Patch No Verify', content)
    const res = await req(
      'http://localhost/api/wiki/patch-no-verify',
      patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'Alpha', text: 'More.' }),
    )
    expect(res.status).toBe(200)
    const row = await env.DB.prepare('SELECT verified_at, verified_by FROM wiki_pages WHERE slug = ?')
      .bind('patch-no-verify')
      .first<{ verified_at: number | null; verified_by: string | null }>()
    expect(row?.verified_at).toBeNull()
    expect(row?.verified_by).toBeNull()
  })
})
