import { assert, describe, expect, test } from '@effect/vitest'
import { Result, Schema } from 'effect'

import { env } from './fixture-api.ts'
import { authHeaders, seedIssueFixture } from './helpers.ts'
import { fetchNativeApi, nativeMcpRequest } from './native-fetch.ts'

const promptArgument = Schema.Struct({ name: Schema.String, required: Schema.Boolean })
const promptDefinition = Schema.Struct({ name: Schema.String, arguments: Schema.Array(promptArgument) })
const promptListResult = Schema.Struct({ prompts: Schema.Array(promptDefinition) })
const promptsList = Schema.Struct({ result: promptListResult })
const promptContent = Schema.Struct({ type: Schema.String, text: Schema.String })
const message = Schema.Struct({ role: Schema.String, content: promptContent })
const messagesResult = Schema.Struct({ messages: Schema.Array(message) })
const promptMessages = Schema.Struct({ result: messagesResult })
const promptError = Schema.Struct({
  error: Schema.Struct({ code: Schema.Finite, message: Schema.String, data: Schema.optionalKey(Schema.Unknown) }),
})

const decodePromptsList = Schema.decodeUnknownResult(promptsList)
const decodePromptMessages = Schema.decodeUnknownResult(promptMessages)
const decodePromptError = Schema.decodeUnknownResult(promptError)

type PromptFixture = Readonly<{
  epicNumber: number
  mcpCall: (method: string, params?: unknown) => Promise<unknown>
}>

const seedPromptFixture = async function seedPromptFixture(): Promise<PromptFixture> {
  const fixture = await seedIssueFixture({ issueTitle: 'Ship the widget' })
  const { token } = fixture
  const { slug } = fixture
  const { workspaceId } = fixture
  const epicId = fixture.issueId
  /*
   * Read the seeded number directly from D1, same reasoning as
   * playbook-compose.test.ts: avoid warming getIssue's KV cache via REST.
   */
  const row = await env.DB.prepare('SELECT number FROM issues WHERE id = ?').bind(epicId).first<{ number: number }>()
  assert.exists(row)
  const epicNumber = row.number

  const mcpCall = async function mcpCall(method: string, params?: unknown): Promise<unknown> {
    const res = await fetchNativeApi(
      `http://localhost/mcp/${workspaceId}`,
      nativeMcpRequest(method, params, authHeaders(token, slug)),
    )
    return res.json()
  }
  return { epicNumber, mcpCall }
}

describe('covers MCP prompts', () => {
  test('prompts/list returns the epic-goal prompt with its arguments', async () => {
    const { mcpCall } = await seedPromptFixture()
    const json = Result.getOrThrow(decodePromptsList(await mcpCall('prompts/list')))
    const prompt = json.result.prompts.find((listedPrompt) => listedPrompt.name === 'epic-goal')
    assert.isDefined(prompt)
    const argNames = prompt.arguments.map((argument) => argument.name)

    expect(argNames).toStrictEqual(['epicRef', 'variant', 'reviewModel', 'cadence', 'checkpointInterval'])
    expect(prompt.arguments.find((argument) => argument.name === 'epicRef')?.required).toBe(true)
    expect(prompt.arguments.find((argument) => argument.name === 'variant')?.required).toBe(false)
  })

  test('prompts/get with only epicRef returns the composed directive as a user message', async () => {
    const { epicNumber, mcpCall } = await seedPromptFixture()
    const json = Result.getOrThrow(
      decodePromptMessages(
        await mcpCall('prompts/get', {
          name: 'epic-goal',
          arguments: { epicRef: `PROJ-${epicNumber}` },
        }),
      ),
    )

    expect(json.result.messages).toMatchObject([{ role: 'user', content: { type: 'text' } }])
    expect(json.result.messages[0].content.text).toContain('Ship the widget')
    expect(json.result.messages[0].content.text).toContain('Self-feed (bounded)')
    expect(json.result.messages[0].content.text).toContain('Human checkpoint')
    expect(json.result.messages[0].content.text).toContain('every 10 completed tickets')
  })

  test('prompts/get honors string-valued variant/reviewModel/cadence/checkpointInterval arguments', async () => {
    const { epicNumber, mcpCall } = await seedPromptFixture()
    const json = Result.getOrThrow(
      decodePromptMessages(
        await mcpCall('prompts/get', {
          name: 'epic-goal',
          arguments: {
            epicRef: `PROJ-${epicNumber}`,
            variant: 'full',
            reviewModel: 'sonnet',
            cadence: '5',
            checkpointInterval: '3',
          },
        }),
      ),
    )
    const { text } = json.result.messages[0].content

    expect(text).toContain('Self-feed (full)')
    expect(text).toContain('every 5 completed tickets')
    expect(text).toContain('adversarial sonnet review')
    expect(text).toContain('every 3 completed tickets')
  })

  test('prompts/get treats empty count arguments as omitted', async () => {
    const { epicNumber, mcpCall } = await seedPromptFixture()
    const json = Result.getOrThrow(
      decodePromptMessages(
        await mcpCall('prompts/get', {
          name: 'epic-goal',
          arguments: { epicRef: `PROJ-${epicNumber}`, cadence: '', checkpointInterval: '' },
        }),
      ),
    )
    const { text } = json.result.messages[0].content

    expect(text).toContain('every 2 completed tickets')
    expect(text).toContain('every 10 completed tickets')
  })

  test('prompts/get on an unresolvable epicRef surfaces the compose error', async () => {
    const { mcpCall } = await seedPromptFixture()
    const json = Result.getOrThrow(
      decodePromptError(
        await mcpCall('prompts/get', {
          arguments: { epicRef: 'PROJ-999999' },
          name: 'epic-goal',
        }),
      ),
    )

    expect(json.error.code).toBe(-32_603)
    expect(json.error.message).toContain('not found')
  })

  test('prompts/get on an unknown prompt name reports invalid parameters', async () => {
    const { mcpCall } = await seedPromptFixture()
    const json = Result.getOrThrow(
      decodePromptError(
        await mcpCall('prompts/get', {
          name: 'does-not-exist',
        }),
      ),
    )

    expect(json.error.message).toContain('does-not-exist')
    expect(json.error.code).toBe(-32_602)
  })
})
