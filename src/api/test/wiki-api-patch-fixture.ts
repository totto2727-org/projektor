import { Schema } from 'effect'
import { expect } from 'vite-plus/test'

import { HTTP_CREATED } from '#contracts/http-status.ts'

import { authHeaders } from './helpers.ts'
import type { JsonRpcError, JsonRpcResult } from './helpers.ts'
import { requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson, IdAndSlugResponse } from './response-json.ts'
import { seedWorkspaceFixture, resetRateLimitAndMcpCall, resetRateLimitAndFetch } from './wiki-api-fixture.ts'
import type { WikiWorkspaceFixture } from './wiki-api-fixture.ts'

export const FieldMessages = Schema.Array(Schema.String).pipe(Schema.mutable)

export const FieldMessagesList = Schema.Array(Schema.String)

export const patchWithoutRevision = function patchWithoutRevision(
  headers: Record<string, string>,
  operation: { op: string } & Record<string, unknown>,
): RequestInit {
  // oxlint-disable-next-line unicorn/no-null -- Wiki patch inputs require baseRevisionId and use JSON null when no base revision exists.
  return requestOptionsWithBody('PATCH', headers, JSON.stringify({ ...operation, baseRevisionId: null }))
}

export const seedWikiPatchFixture = async function seedWikiPatchFixture(): Promise<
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
    expect(res.status).toBe(HTTP_CREATED)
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

export const TWO_SECTIONS = '## Alpha\nAlpha body.\n\n## Beta\nBeta body.\n'
