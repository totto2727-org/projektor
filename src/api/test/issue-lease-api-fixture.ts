import { String, Predicate } from 'effect'

import { currentEpochSeconds } from '#contracts/time.ts'

import { env } from './fixture-api.ts'
import { authHeaders } from './helpers.ts'
import type { seedProjectFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { IdResponse, readNativeJson } from './response-json.ts'

export type LeaseProjectFixture = Awaited<ReturnType<typeof seedProjectFixture>>

export const registerAgent = async function registerAgent(
  { token, slug }: LeaseProjectFixture,
  name: string,
): Promise<string> {
  const res = await fetchNativeApi('http://localhost/api/agents', {
    body: JSON.stringify({ name }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
  const session = await readNativeJson(res, IdResponse)
  return session.id
}

export const claim = async function claim(
  { token, slug }: LeaseProjectFixture,
  issueId: string,
  agentId: string,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/issues/${issueId}/claim`, {
    body: JSON.stringify({ agentId }),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

export const release = async function release(
  { token, slug }: LeaseProjectFixture,
  issueId: string,
  agentId?: string,
): Promise<Response> {
  return fetchNativeApi(`http://localhost/api/issues/${issueId}/release`, {
    body: Predicate.isNotNullish(agentId) && String.isNonEmpty(agentId) ? JSON.stringify({ agentId }) : undefined,
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

export const prepareStaleHeartbeat = function prepareStaleHeartbeat(
  agentId: string,
  secondsAgo = 200,
): D1PreparedStatement {
  const stale = currentEpochSeconds() - secondsAgo
  return env.DB.prepare('UPDATE agent_sessions SET last_heartbeat_at = ? WHERE id = ?').bind(stale, agentId)
}
