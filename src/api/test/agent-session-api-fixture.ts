import { authHeaders, seedProjectFixture } from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'

export interface AgentApiTestContext {
  projectFixture: Awaited<ReturnType<typeof seedProjectFixture>>
}

type AgentRequestAuth = Pick<AgentApiTestContext['projectFixture'], 'slug' | 'token'>

export const registerAgent = async function registerAgent(
  { slug, token }: AgentRequestAuth,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetchNativeApi('http://localhost/api/agents', {
    body: JSON.stringify(body),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

export const startWork = async function startWork(
  { slug, token }: AgentRequestAuth,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetchNativeApi('http://localhost/api/agents/start-work', {
    body: JSON.stringify(body),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

export const finishWork = async function finishWork(
  { slug, token }: AgentRequestAuth,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetchNativeApi('http://localhost/api/agents/finish-work', {
    body: JSON.stringify(body),
    headers: authHeaders(token, slug),
    method: 'POST',
  })
}

export const listAgents = async function listAgents(
  { slug, token }: AgentRequestAuth,
  params: Record<string, string> = {},
): Promise<Response> {
  const qs = new URLSearchParams(params).toString()
  return fetchNativeApi(`http://localhost/api/agents${qs ? `?${qs}` : ''}`, {
    headers: authHeaders(token, slug),
  })
}

export const seedAgentContext = async function seedAgentContext(context: AgentApiTestContext): Promise<void> {
  context.projectFixture = await seedProjectFixture()
}
