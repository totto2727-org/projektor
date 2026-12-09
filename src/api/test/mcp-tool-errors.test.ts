import { afterAll, assert, beforeAll, beforeEach, describe, expect, test } from '@effect/vitest'
/*
 * PROJ-893: a failed tools/call is a tool *result* (`isError: true`) with a code and a
 * next-step hint, so the model can self-correct. JSON-RPC errors are reserved for protocol
 * faults; scope denials stay an HTTP 403 with a WWW-Authenticate challenge (PROJ-651).
 */
import { Predicate } from 'effect'

import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import { seedIssueFixture, seedProjectFixture, toolError } from './helpers.ts'
import type { ToolErrorBody } from './helpers.ts'
import { fetchNativeMcpTool } from './native-fetch.ts'
import {
  IdListResponse,
  McpRpcResponse,
  OkResponse,
  SlugResponse,
  parseNativeMcpText,
  readNativeJson,
} from './response-json.ts'

const firstContentText = (reply: typeof McpRpcResponse.Type): string => {
  const text = reply.result?.content?.[0]?.text
  assert(Predicate.isString(text), 'expected MCP tool content')
  return text
}

interface ToolErrorFixture {
  fixture: Awaited<ReturnType<typeof seedIssueFixture>>
}

// This suite makes more calls per token than vite.config.ts's RATE_LIMIT_API_MAX.
const prevApiMax = env.RATE_LIMIT_API_MAX
const raiseApiLimit = (): void => {
  env.RATE_LIMIT_API_MAX = '1000'
}
const restoreApiLimit = (): void => {
  env.RATE_LIMIT_API_MAX = prevApiMax
}
const seedToolScenario = async (scenario: ToolErrorFixture): Promise<void> => {
  const fixture = await seedIssueFixture({ role: 'owner' })
  scenario.fixture = fixture
}

const call = async function call(
  scenario: ToolErrorFixture,
  name: string,
  args: unknown,
): Promise<typeof McpRpcResponse.Type> {
  const { workspaceId, token } = scenario.fixture
  const res = await fetchNativeMcpTool(workspaceId, { name, arguments: args }, { Authorization: `Bearer ${token}` })

  expect(res.status).toBe(200)

  return readNativeJson(res, McpRpcResponse)
}

/**
 * Asserts the failure is a tool result (not a JSON-RPC error) and returns its body.
 *
 * @param {string} name The name of the MCP tool to call.
 * @param {unknown} args The arguments to send to the tool.
 * @param {ToolErrorFixture} scenario The seeded workspace and token used for the request.
 * @returns {Promise<ToolErrorBody>} The structured tool error body after the response assertions pass.
 */
const failure = async function failure(
  scenario: ToolErrorFixture,
  name: string,
  args: unknown,
): Promise<ToolErrorBody> {
  const res = await call(scenario, name, args)

  expect(res.error, 'must not be a JSON-RPC error').toBeUndefined()
  expect(res.result?.isError).toBe(true)

  const body = toolError(res)
  assert.isDefined(body)
  return body
}

describe('covers PROJ-893: MCP tool failures are isError results', () => {
  beforeAll(raiseApiLimit)

  beforeEach<ToolErrorFixture>(seedToolScenario)

  afterAll(restoreApiLimit)

  test<ToolErrorFixture>('not_found on an issue ref: code, message, and a hint naming the ref format and search_issues', async (scenario) => {
    const toolFailure = await failure(scenario, 'get_issue', { ref: 'PROJ-99999' })

    expect(toolFailure.code).toBe('not_found')
    expect(toolFailure.message).toMatch(/not found/iu)
    expect(toolFailure.hint).toContain('PROJ-42')
    expect(toolFailure.hint).toContain('search_issues')
  })

  test<ToolErrorFixture>('not_found on a wiki slug: the hint points at search_wiki', async (scenario) => {
    const toolFailure = await failure(scenario, 'get_wiki_page', { slug: 'no-such-page' })

    expect(toolFailure.code).toBe('not_found')
    expect(toolFailure.hint).toContain('search_wiki')
  })

  test<ToolErrorFixture>('not_found on an unknown agent session hints at register_agent, not at issue refs', async (scenario) => {
    const toolFailure = await failure(scenario, 'heartbeat_agent', { id: await runTestEffect(fixtureUuid) })

    expect(toolFailure.code).toBe('not_found')
    expect(toolFailure.hint).toContain('register_agent')
  })

  test<ToolErrorFixture>('validation: the offending fields are named in `fields` and in the hint', async (scenario) => {
    const toolFailure = await failure(scenario, 'create_wiki_page', { title: '', content: 'x' })

    expect(toolFailure.code).toBe('validation')
    expect(toolFailure.fields).toHaveProperty('title')
    expect(toolFailure.hint).toContain('title')
  })

  test<ToolErrorFixture>('validation: a missing required argument is named', async (scenario) => {
    // oxlint-disable-next-line rules/no-empty-object -- Send a valid argument object with the required id absent, rather than a malformed tool call.
    const toolFailure = await failure(scenario, 'get_project', {})

    expect(toolFailure.code).toBe('validation')
    expect(toolFailure.message).toMatch(/Missing required argument/u)
    expect(toolFailure.fields).toBeDefined()
    expect(toolFailure.hint).toMatch(/^Fix /u)
  })

  test<ToolErrorFixture>('validation: a wrongly-typed argument is caught before the handler runs', async (scenario) => {
    const toolFailure = await failure(scenario, 'get_issue', { ref: 42 })

    expect(toolFailure.code).toBe('validation')
    expect(toolFailure.fields).toHaveProperty('ref')
  })
})

describe('covers PROJ-893: MCP tool failures are isError results (continued)', () => {
  beforeAll(raiseApiLimit)

  beforeEach<ToolErrorFixture>(seedToolScenario)

  afterAll(restoreApiLimit)

  test('forbidden: the hint says what role is needed', async () => {
    const viewer = await seedProjectFixture({ role: 'viewer' })
    const res = await fetchNativeMcpTool(
      viewer.workspaceId,
      { arguments: { name: 'Nope', key: 'NOPE' }, name: 'create_project' },
      { Authorization: `Bearer ${viewer.token}` },
    )
    const body = await readNativeJson(res, McpRpcResponse)

    expect(body.error).toBeUndefined()

    const problem = toolError(body)

    expect(problem?.code).toBe('forbidden')
    expect(problem?.hint).toContain('viewer')
  })

  test<ToolErrorFixture>('a stale wiki save returns retry hints and the current revision', async (scenario) => {
    const created = parseNativeMcpText(
      firstContentText(await call(scenario, 'create_wiki_page', { title: 'Locked Doc', content: 'v1' })),
      SlugResponse,
    )
    await call(scenario, 'update_wiki_page', { slug: created.slug, content: 'v2' })
    const revisions = parseNativeMcpText(
      firstContentText(await call(scenario, 'list_wiki_revisions', { slug: created.slug })),
      IdListResponse,
    )
    const baseRevision = { kind: 'matches', revisionId: revisions[0].id }
    const update = await call(scenario, 'update_wiki_page', { slug: created.slug, content: 'v3', baseRevision })

    expect(parseNativeMcpText(firstContentText(update), OkResponse).ok).toBe(true)

    const toolFailure = await failure(scenario, 'update_wiki_page', {
      slug: created.slug,
      content: 'v4',
      baseRevision,
    })

    expect(toolFailure.code).toBe('conflict')
    expect(toolFailure.hint).toContain('get_wiki_page')
    expect(toolFailure.hint).toContain('patch_wiki_page')
    expect(toolFailure.details?.currentRevisionId).toBeTypeOf('string')
  })

  test<ToolErrorFixture>('a successful call is not flagged', async (scenario) => {
    const res = await call(scenario, 'get_issue', { ref: `PROJ-1` })

    expect(res.error).toBeUndefined()
    expect(res.result?.isError).toBeUndefined()
  })
})
