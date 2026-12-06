import { Array, Option, Predicate, Schema } from 'effect'
import { assert, expect } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import type { authHeaders } from '#api/test/helpers.ts'
import { hashToken } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { readNativeJson, TokenLinkResponse } from '#api/test/response-json.ts'
import { HTTP_CREATED, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { currentEpochSeconds } from '#contracts/time.ts'

export interface ShareFixture {
  issueId: string
  workspaceId: string
  tokenAlias?: string
  headers: { Home: ReturnType<typeof authHeaders> }
}
export const shareTitle = 'Portable shared issue'
const neverIssued = '00000000000000000000000000000000'
const publicRead = async (fixture: ShareFixture): Promise<Response> =>
  fetchNativeApi(`http://localhost/api/share/${fixture.tokenAlias ?? neverIssued}`)
export const shareRequest = async (fixture: ShareFixture, command: string): Promise<Response | undefined> => {
  if (command === 'getPublic') {
    return publicRead(fixture)
  }
  if (command === 'expireShare') {
    assert.isDefined(fixture.tokenAlias)
    const result = await env.DB.prepare(
      'UPDATE share_tokens SET expires_at=? WHERE id=? AND workspace_id=? RETURNING id',
    )
      .bind(currentEpochSeconds(), await hashToken(fixture.tokenAlias), fixture.workspaceId)
      .first<string>('id')
    expect(result).toBe(await hashToken(fixture.tokenAlias))
    return undefined
  }
  const response = await fetchNativeApi(`http://localhost/api/issues/${fixture.issueId}/share`, {
    method: command === 'mintShare' ? 'POST' : 'DELETE',
    headers: fixture.headers.Home,
  })
  if (command === 'mintShare' && response.status === HTTP_CREATED) {
    const share = await readNativeJson(response, TokenLinkResponse)
    expect(share.token).toMatch(/^[\da-f]{32}$/u)
    expect(share.url).toBe(`/share/${share.token}`)
    fixture.tokenAlias = share.token
  }
  return response
}
export const shareObservation = async (fixture: ShareFixture): Promise<{ share: string; publicVisible: boolean }> => {
  const rows = await env.DB.prepare('SELECT id,expires_at FROM share_tokens WHERE issue_id=? AND workspace_id=?')
    .bind(fixture.issueId, fixture.workspaceId)
    .all<{ id: string; expires_at: number }>()
  const record = Option.getOrUndefined(Array.head(rows.results))
  expect(rows.results).toStrictEqual(record ? [record] : [])
  if (record) {
    assert.isDefined(fixture.tokenAlias)
    expect(record.id).toBe(await hashToken(fixture.tokenAlias))
  }
  const response = await publicRead(fixture)
  assert.include([HTTP_OK, HTTP_NOT_FOUND], response.status)
  if (response.status === HTTP_OK) {
    const issue = await readNativeJson(response, Schema.Struct({ title: Schema.String, expires_at: Schema.Number }))
    expect(issue.title).toBe(shareTitle)
    expect(issue.expires_at).toBe(record?.expires_at)
    expect(issue).not.toHaveProperty('workspace_id')
    expect(issue).not.toHaveProperty('created_by_id')
  }
  const state = Predicate.isNullish(record) ? 'Unissued' : 'Current'
  return { share: record && record.expires_at <= currentEpochSeconds() ? 'Expired' : state, publicVisible: response.ok }
}
