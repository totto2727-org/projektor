import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { authHeaders } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { TokenResponse, readNativeJson } from './response-json.ts'

type FeedbackSourceFixture = Readonly<{ projectId: string; token: string; slug: string }>

const DEFAULT_SOURCE_BODY = Object.freeze({ name: 'Widget' })

export const postSource = async function postSource(
  fixture: FeedbackSourceFixture,
  body: Record<string, unknown> = DEFAULT_SOURCE_BODY,
): Promise<Response> {
  return fetchNativeApi(
    `http://localhost/api/projects/${fixture.projectId}/feedback-sources`,
    requestOptionsWithBody('POST', authHeaders(fixture.token, fixture.slug), JSON.stringify(body)),
  )
}

export const mintSource = async function mintSource(
  fixture: FeedbackSourceFixture,
  body?: Record<string, unknown>,
): Promise<string> {
  const res = await postSource(fixture, body)
  const source = await readNativeJson(res, TokenResponse)
  return source.token
}

export const seedFeedbackRow = async function seedFeedbackRow(
  sourceId: string,
  { workspaceId, projectId }: Readonly<{ workspaceId: string; projectId: string }>,
  opts: Readonly<{ body?: string; status?: string }> = {},
): Promise<string> {
  const id = await runTestEffect(fixtureUuid)
  const now = currentEpochSeconds()
  await env.DB.prepare(
    `INSERT INTO feedback (id, source_id, workspace_id, project_id, body, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, sourceId, workspaceId, projectId, opts.body ?? 'seed', opts.status ?? 'new', now)
    .run()
  return id
}
