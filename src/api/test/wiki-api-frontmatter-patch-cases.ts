import { Schema } from 'effect'
import { expect } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_BAD_REQUEST, HTTP_OK } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, toolError } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, TitleListResponse, IdListResponse, SlugResponse } from './response-json.ts'
import { mcpData, isMcpError } from './wiki-api-fixture.ts'
import {
  seedWikiPatchFixture,
  TWO_SECTIONS,
  patchWithoutRevision,
  FieldMessages,
  FieldMessagesList,
} from './wiki-api-patch-fixture.ts'

const emptyLength = 0

export const addFrontmatter = async (): Promise<void> => {
  const { createPage, req, slug, token } = await seedWikiPatchFixture()
  await createPage('patch-frontmatter-new', 'Patch Frontmatter New', TWO_SECTIONS)
  const res = await req(
    'http://localhost/api/wiki/patch-frontmatter-new',
    patchWithoutRevision(authHeaders(token, slug), { op: 'set_frontmatter', values: { status: 'current' } }),
  )
  expect(res.status).toBe(HTTP_OK)
  const pageResponse = await req('http://localhost/api/wiki/patch-frontmatter-new', {
    headers: authHeaders(token, slug),
  })
  const page = await readNativeJson(pageResponse, Schema.Struct({ content: Schema.String, status: Schema.String }))
  expect(page.status).toBe('current')
  expect(page.content).toMatch(/^---\nstatus: current\n---\n/u)
  expect(page.content).toContain(TWO_SECTIONS.trim())
}

export const preserveOtherKeys = async (): Promise<void> => {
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
  expect(res.status).toBe(HTTP_OK)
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
}

export const removeFrontmatterKey = async (): Promise<void> => {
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
  expect(res.status).toBe(HTTP_OK)
  const pageResponse = await req('http://localhost/api/wiki/patch-frontmatter-remove', {
    headers: authHeaders(token, slug),
  })
  const page = await readNativeJson(pageResponse, ApiResults.apiGetWikiPage)
  expect(page.type).toBeNull()
  expect(page.status).toBe('draft')
}

export const rejectInvalidValue = async (): Promise<void> => {
  const { createPage, req, slug, token } = await seedWikiPatchFixture()
  await createPage('patch-frontmatter-invalid', 'Patch Frontmatter Invalid', TWO_SECTIONS)
  const res = await req(
    'http://localhost/api/wiki/patch-frontmatter-invalid',
    patchWithoutRevision(authHeaders(token, slug), {
      op: 'set_frontmatter',
      values: { status: 'not-a-real-status' },
    }),
  )
  expect(res.status).toBe(HTTP_BAD_REQUEST)
  const bodyShape = Schema.Struct({
    error: Schema.Struct({
      fieldErrors: Schema.Struct({ values: FieldMessagesList }),
    }),
  })
  const body = await readNativeJson(res, bodyShape)
  expect(body.error.fieldErrors.values).not.toHaveLength(emptyLength)
}

export const rejectEmptyValues = async (): Promise<void> => {
  const { createPage, req, slug, token } = await seedWikiPatchFixture()
  await createPage('patch-frontmatter-empty', 'Patch Frontmatter Empty', TWO_SECTIONS)
  const res = await req(
    'http://localhost/api/wiki/patch-frontmatter-empty',
    patchWithoutRevision(authHeaders(token, slug), { op: 'set_frontmatter', values: {} }),
  )
  expect(res.status).toBe(HTTP_BAD_REQUEST)
}

export const demoteDeprecatedPage = async (): Promise<void> => {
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
  expect(results.map((result) => result.title)).toStrictEqual(['Patch Frontmatter Current', 'Patch Frontmatter Demote'])
}

export const acceptStaleMetadataBase = async (): Promise<void> => {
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
  expect(res.status).toBe(HTTP_OK)
}

export const rejectForeignMetadataBase = async (): Promise<void> => {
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
  expect(res.status).toBe(HTTP_BAD_REQUEST)
}

export const setFrontmatterViaMcp = async (): Promise<void> => {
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
}
