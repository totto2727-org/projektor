import { describe, test, expect, assert } from '@effect/vitest'
import { Schema } from 'effect'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedFilesApiFixture, mcpToolResult, mcpCall, ENTITY_ID } from './files-test-fixture.ts'
import { env } from './fixture-api.ts'
import { authHeaders, toolError, seedFixture, seedWorkspaceRoles } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { JsonListResponse, readNativeJson, IdResponse } from './response-json.ts'

const CreatedAttachment = Schema.Struct({ id: Schema.String, kind: Schema.String })

const NamedAttachment = Schema.Struct({ id: Schema.String, filename: Schema.String })

const AttachmentList = Schema.Array(
  Schema.Struct({ id: Schema.String, filename: Schema.String, url: Schema.optionalKey(Schema.String) }),
)

const DeletedAttachment = Schema.Struct({ ok: Schema.Literal(true) })

const scenarios: [title: string, run: () => Promise<void>][] = [
  [
    'create_link_attachment + list_attachments + get_attachment + delete_attachment round-trip',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedFilesApiFixture()
      const headers = authHeaders(token, slug)
      const entityId = await runTestEffect(fixtureUuid)

      const created = await mcpToolResult(
        { workspaceId, headers },
        {
          name: 'create_link_attachment',
          arguments: { kind: 'url', entityType: 'issue', entityId, url: 'https://example.com', label: 'Docs' },
        },
        CreatedAttachment,
      )

      expect(created.kind).toBe('url')

      const list = await mcpToolResult(
        { workspaceId, headers },
        { name: 'list_attachments', arguments: { entityType: 'issue', entityId } },
        AttachmentList,
      )

      expect(list.map(({ id, url }) => ({ id, url }))).toStrictEqual([{ id: created.id, url: 'https://example.com' }])

      const meta = await mcpToolResult(
        { workspaceId, headers },
        { name: 'get_attachment', arguments: { id: created.id } },
        NamedAttachment,
      )

      expect(meta.filename).toBe('Docs')

      await mcpToolResult(
        { workspaceId, headers },
        { name: 'delete_attachment', arguments: { id: created.id } },
        DeletedAttachment,
      )

      const afterDelete = await mcpToolResult(
        { workspaceId, headers },
        { name: 'list_attachments', arguments: { entityType: 'issue', entityId } },
        JsonListResponse,
      )

      expect(afterDelete).toHaveLength(0)
    },
  ],

  [
    'get_attachment returns a not_found tool error for an unknown id',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedFilesApiFixture()
      const res = await mcpCall(
        workspaceId,
        { name: 'get_attachment', arguments: { id: await runTestEffect(fixtureUuid) } },
        authHeaders(token, slug),
      )

      expect('error' in res).toBe(false)
      expect(toolError(res)?.code).toBe('not_found')
    },
  ],

  [
    'create_link_attachment rejects a wiki_ref for a non-existent page',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedFilesApiFixture()
      const res = await mcpCall(
        workspaceId,
        {
          name: 'create_link_attachment',
          arguments: {
            kind: 'wiki_ref',
            entityType: 'issue',
            entityId: await runTestEffect(fixtureUuid),
            wikiPageId: await runTestEffect(fixtureUuid),
          },
        },
        authHeaders(token, slug),
      )

      expect('error' in res).toBe(false)
      expect(toolError(res)?.code).toBe('not_found')
    },
  ],

  [
    'delete_attachment via MCP also removes the underlying R2 object for uploaded files',
    async (): Promise<void> => {
      const { slug, token, workspaceId } = await seedFilesApiFixture()
      const form = new FormData()
      form.append('file', new File(['mcp delete test'], 'mcp.txt', { type: 'text/plain' }))
      form.append('entityType', 'issue')
      form.append('entityId', await runTestEffect(fixtureUuid))
      const uploadRes = await fetchNativeApi('http://localhost/api/files', {
        body: form,
        headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Slug': slug },
        method: 'POST',
      })
      const { id } = await readNativeJson(uploadRes, IdResponse)

      const row = await env.DB.prepare('SELECT r2_key FROM attachments WHERE id = ?')
        .bind(id)
        .first<{ r2_key: string }>()
      assert(row, 'Expected the stored attachment row')

      await expect(env.R2.get(row.r2_key)).resolves.not.toBeNull()

      await mcpToolResult(
        { workspaceId, headers: authHeaders(token, slug) },
        { name: 'delete_attachment', arguments: { id } },
        DeletedAttachment,
      )

      await expect(env.R2.get(row.r2_key)).resolves.toBeNull()
    },
  ],

  [
    'list_attachments scopes by workspace — another workspace sees no rows for the same entityId',
    async (): Promise<void> => {
      await seedFilesApiFixture()
      const other = await seedFixture()
      const result = await mcpToolResult(
        { workspaceId: other.workspace.id, headers: authHeaders(other.token, other.workspace.slug) },
        { name: 'list_attachments', arguments: { entityType: 'issue', entityId: ENTITY_ID } },
        JsonListResponse,
      )

      expect(result).toStrictEqual([])
    },
  ],

  [
    'create_link_attachment via MCP rejects a viewer session with a forbidden tool error',
    async (): Promise<void> => {
      await seedFilesApiFixture()
      const { workspace, viewer } = await seedWorkspaceRoles()
      const res = await mcpCall(
        workspace.id,
        {
          name: 'create_link_attachment',
          arguments: {
            kind: 'url',
            entityType: 'issue',
            entityId: await runTestEffect(fixtureUuid),
            url: 'https://example.com',
          },
        },
        authHeaders(viewer.token, workspace.slug),
      )

      expect('error' in res).toBe(false)
      expect(toolError(res)?.code).toBe('forbidden')
    },
  ],

  [
    'delete_attachment via MCP rejects a viewer session with a forbidden tool error',
    async (): Promise<void> => {
      await seedFilesApiFixture()
      const { workspace, owner, viewer } = await seedWorkspaceRoles()
      const created = await mcpToolResult(
        { workspaceId: workspace.id, headers: authHeaders(owner.token, workspace.slug) },
        {
          name: 'create_link_attachment',
          arguments: {
            kind: 'url',
            entityType: 'issue',
            entityId: await runTestEffect(fixtureUuid),
            url: 'https://example.com',
          },
        },
        IdResponse,
      )

      const res = await mcpCall(
        workspace.id,
        { name: 'delete_attachment', arguments: { id: created.id } },
        authHeaders(viewer.token, workspace.slug),
      )

      expect('error' in res).toBe(false)
      expect(toolError(res)?.code).toBe('forbidden')
    },
  ],
]

describe('files MCP tools', () => {
  test.for(scenarios)('%s', async ([, run]) => {
    expect.hasAssertions()

    await run()
  })
})
