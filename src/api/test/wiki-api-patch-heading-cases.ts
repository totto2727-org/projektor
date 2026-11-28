import { Schema } from 'effect'
import { expect } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { toolError, authHeaders } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { SlugResponse, readNativeJson } from './response-json.ts'
import { mcpData, isMcpError, readWikiBaseRevision } from './wiki-api-fixture.ts'
import { seedWikiPatchFixture, patchWithoutRevision, FieldMessages, TWO_SECTIONS } from './wiki-api-patch-fixture.ts'

export const reportAmbiguousHeadingViaMcp = async (): Promise<void> => {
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
}

export const ignoreFencedHeadings = async (): Promise<void> => {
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
  expect(res.status).toBe(HTTP_OK)
  const page = await getPage('patch-fenced')
  /*
   * The whole fenced block belonged to Setup, so it goes with the replaced body —
   * intact, not shredded into an orphan closing fence.
   */
  expect(page.content).not.toMatch(/pnpm i|```/u)
  expect(page.content).toContain('## Setup\nReplaced.')
  expect(page.content).toContain('## Usage\nUse it.')
}

export const ignoreYamlHeadings = async (): Promise<void> => {
  const { createPage, req, slug, token } = await seedWikiPatchFixture()
  const content = '---\ntype: runbook\n# a yaml comment\nstatus: current\n---\n\n## Alpha\nAlpha body.\n'
  await createPage('patch-fm-comment', 'Patch FM Comment', content)
  const res = await req(
    'http://localhost/api/wiki/patch-fm-comment',
    patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'a yaml comment', text: 'x' }),
  )
  expect(res.status).toBe(HTTP_NOT_FOUND)
  const body = await readNativeJson(res, Schema.Struct({ currentHeadings: FieldMessages }))
  expect(body.currentHeadings).toStrictEqual(['Alpha'])
}

export const rejectDuplicateHeading = async (): Promise<void> => {
  const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
  const content = '# Notes\nOne.\n\n## Other\nx\n\n## Notes\nTwo.\n'
  await createPage('patch-ambiguous', 'Patch Ambiguous', content)
  const res = await req(
    'http://localhost/api/wiki/patch-ambiguous',
    patchWithoutRevision(authHeaders(token, slug), { op: 'replace_section', heading: 'Notes', text: 'Replaced.' }),
  )
  expect(res.status).toBe(HTTP_BAD_REQUEST)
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
}

export const avoidExtraBlankLines = async (): Promise<void> => {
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
    expect(res.status).toBe(HTTP_OK)
  })
  const page = await getPage('patch-blanklines')
  expect(page.content).not.toContain('\n\n\n')
  expect(page.content).toContain('## Alpha\nSecond.\n\nFirst.\n\nAlpha body.')
}

export const preserveVerificationStamp = async (): Promise<void> => {
  const { createPage, req, slug, token } = await seedWikiPatchFixture()
  const content = '---\ntype: runbook\n---\n\n## Alpha\nAlpha body.\n'
  await createPage('patch-no-verify', 'Patch No Verify', content)
  const res = await req(
    'http://localhost/api/wiki/patch-no-verify',
    patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'Alpha', text: 'More.' }),
  )
  expect(res.status).toBe(HTTP_OK)
  const row = await env.DB.prepare('SELECT verified_at, verified_by FROM wiki_pages WHERE slug = ?')
    .bind('patch-no-verify')
    .first<{ verified_at: number | null; verified_by: string | null }>()
  expect(row?.verified_at).toBeNull()
  expect(row?.verified_by).toBeNull()
}
