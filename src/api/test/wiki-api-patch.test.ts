import { Schema, Predicate } from 'effect'
import { expect, describe, test } from 'vite-plus/test'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { authHeaders, seedWorkspaceRoles, toolError } from './helpers.ts'
import { requestOptionsWithBody, fetchNativeApi } from './native-fetch.ts'
import { resetRateLimits } from './rate-limit-reset.ts'
import { readNativeJson, JsonListResponse, IdListResponse, SlugResponse } from './response-json.ts'
import type { WikiCase } from './wiki-api-fixture.ts'
import { mcpData, isMcpError } from './wiki-api-fixture.ts'
import {
  addFrontmatter,
  preserveOtherKeys,
  removeFrontmatterKey,
  rejectInvalidValue,
  rejectEmptyValues,
  demoteDeprecatedPage,
  acceptStaleMetadataBase,
  rejectForeignMetadataBase,
  setFrontmatterViaMcp,
} from './wiki-api-frontmatter-patch-cases.ts'
import { seedWikiPatchFixture, TWO_SECTIONS, patchWithoutRevision, FieldMessages } from './wiki-api-patch-fixture.ts'
import {
  reportAmbiguousHeadingViaMcp,
  ignoreFencedHeadings,
  ignoreYamlHeadings,
  rejectDuplicateHeading,
  avoidExtraBlankLines,
  preserveVerificationStamp,
} from './wiki-api-patch-heading-cases.ts'

const patchOperationsCases: WikiCase[] = [
  [
    'covers REST: append_to_section adds text at the end of the target section only',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: replace_section replaces the section body, keeping the heading',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: insert_after_heading inserts content directly under the heading, before the existing body',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: append_to_page appends at the very end regardless of section structure',
    async (): Promise<void> => {
      const { createPage, getPage, req, slug, token } = await seedWikiPatchFixture()
      await createPage('patch-append-page', 'Patch Append Page', TWO_SECTIONS)
      const res = await req(
        'http://localhost/api/wiki/patch-append-page',
        patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_page', text: '## Gamma\nGamma body.' }),
      )
      expect(res.status).toBe(200)
      const page = await getPage('patch-append-page')
      expect(page.content.trim().endsWith('## Gamma\nGamma body.')).toBe(true)
    },
  ],
  [
    'covers REST: patch creates a revision, restorable via list_wiki_revisions',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: unknown heading is rejected with a structured error listing current headings',
    async (): Promise<void> => {
      const { createPage, req, slug, token } = await seedWikiPatchFixture()
      await createPage('patch-missing-heading', 'Patch Missing Heading', TWO_SECTIONS)
      const res = await req(
        'http://localhost/api/wiki/patch-missing-heading',
        patchWithoutRevision(authHeaders(token, slug), { op: 'append_to_section', heading: 'Gamma', text: 'x' }),
      )
      expect(res.status).toBe(404)
      const body = await readNativeJson(res, Schema.Struct({ currentHeadings: FieldMessages, error: Schema.String }))
      expect(body.currentHeadings).toStrictEqual(['Alpha', 'Beta'])
    },
  ],
  [
    'covers REST: disjoint-section writes never conflict — two patches vs. a stale baseRevisionId both succeed',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: a same-section conflict is rejected with a structured diff',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: a section deleted since baseRevisionId surfaces as a not-found error, not a silent conflict',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: patch preserves existing YAML frontmatter untouched',
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: viewer role cannot patch a workspace-level page',
    async (): Promise<void> => {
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
    },
  ],
  [
    "covers REST: baseRevisionId that doesn't belong to the page is rejected with a validation error",
    async (): Promise<void> => {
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
    },
  ],
  /*
   * PROJ-524: append_to_page skips the *conflict* check for baseRevisionId (append is
   * commutative), but still must validate the id belongs to the page — same as the
   * section-addressed ops above — so a caller confused about which page it's targeting
   * gets a signal instead of silent acceptance.
   */
  [
    "covers REST: append_to_page rejects a baseRevisionId that doesn't belong to the page",
    async (): Promise<void> => {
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
    },
  ],
  [
    'covers REST: append_to_page accepts a stale baseRevisionId belonging to the page (staleness ignored here)',
    async (): Promise<void> => {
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
    },
  ],
  ['covers REST: set_frontmatter adds a frontmatter block to a page that had none', addFrontmatter],
  ['covers REST: set_frontmatter preserves other existing frontmatter keys', preserveOtherKeys],
  ['covers REST: set_frontmatter with a null value removes that key', removeFrontmatterKey],
  ['covers REST: set_frontmatter rejects an invalid value with a structured validation error', rejectInvalidValue],
  ['covers REST: set_frontmatter rejects an empty values map', rejectEmptyValues],
  ['covers REST: set_frontmatter flips status to deprecated in one call and search demotes it', demoteDeprecatedPage],
  ['covers REST: set_frontmatter accepts a stale baseRevisionId belonging to the page', acceptStaleMetadataBase],
  ["covers REST: set_frontmatter rejects a baseRevisionId that doesn't belong to the page", rejectForeignMetadataBase],
  ['covers MCP: set_frontmatter parity — sets a key, preserves others, over MCP', setFrontmatterViaMcp],
  [
    "covers MCP: patch_wiki_page parity — disjoint sections don't conflict, same section does",
    async (): Promise<void> => {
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
    },
  ],
  /*
   * PROJ-523: the sibling ambiguous-heading case is a ValidationError, not a
   * NotFoundError — before PROJ-508's error.data plumbing it collapsed to a bare
   * "Invalid params" over MCP, dropping the duplicate-heading detail REST callers
   * got via body.error.formErrors. Twin of the REST test below.
   */
  [
    'covers MCP: patch_wiki_page rejects an ambiguous heading with formErrors as the tool error message',
    reportAmbiguousHeadingViaMcp,
  ],
  /*
   * PROJ-490: `#` lines only start a section in ordinary block context. A shell
   * comment in a fenced code block is the most common line in a runbook — treating
   * it as a heading would end the enclosing section mid-fence and a replace would
   * eat the opening fence, leaving an orphaned closing one.
   */
  ['covers REST: a `#` line inside a fenced code block is not a heading', ignoreFencedHeadings],
  ['covers REST: a `#` line inside the YAML frontmatter block is not a heading', ignoreYamlHeadings],
  [
    'covers REST: a heading appearing twice is rejected as ambiguous rather than silently patching the first',
    rejectDuplicateHeading,
  ],
  ['covers REST: repeated insert_after_heading does not accumulate blank lines', avoidExtraBlankLines],
  ['covers REST: patch does not stamp verified_at as a side effect', preserveVerificationStamp],
]

/*
 * PROJ-490: section-addressed patch operations (R8). Disjoint-section writes must
 * never conflict — that's the headline behavior a naive whole-page baseRevisionId
 * check would break.
 */
describe('wiki patch operations (PROJ-490)', () => {
  test.for(patchOperationsCases)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })
})
