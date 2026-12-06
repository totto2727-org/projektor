import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { Array, Data, Predicate, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, createFixtureServiceContext, seedProjectFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'
import apiWorker from '#api/worker.ts'
import { createIssue } from '#commands/issues.ts'
import { HTTP_CREATED } from '#contracts/http-status.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

const Topic = Schema.Literals(['AllTopics', 'ExactCreation', 'IssueFamily', 'CommentsOnly'])
const Cmd = Schema.Union([
  Schema.Struct({ name: Schema.Literals(['reset', 'ping', 'closeSocket']) }),
  Schema.Struct({ name: Schema.Literal('configure'), params: Schema.Struct({ on: Schema.Boolean }) }),
  Schema.Struct({ name: Schema.Literal('open'), params: Schema.Struct({ upgrade: Schema.Boolean }) }),
  Schema.Struct({ name: Schema.Literal('subscribe'), params: Schema.Struct({ to: Topic }) }),
  Schema.Struct({ name: Schema.Literal('createIssue'), params: Schema.Struct({ transportOK: Schema.Boolean }) }),
])
const Row = Schema.Struct({ ordinal: Schema.Number, scenario: Schema.String, action: Cmd })
const capture = import.meta.glob<string>('./hub-requests.tmp.ndjson', { eager: true, query: '?raw', import: 'default' })
const trace = capture['./hub-requests.tmp.ndjson']
  .trim()
  .split('\n')
  .map((line) => {
    const row: unknown = JSON.parse(line)
    assert(Schema.is(Row)(row))
    return row
  })
const topics = {
  AllTopics: [],
  ExactCreation: ['issue.created'],
  IssueFamily: ['issue.*'],
  CommentsOnly: ['comment.*'],
} satisfies Record<typeof Topic.Type, string[]>
const eventTypes = Schema.Array(Schema.String)
const frames = Schema.Union([
  Schema.Struct({ type: Schema.Literal('pong'), timestamp: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal('subscribed'),
    filters: Schema.Struct({ eventTypes }),
    timestamp: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal('issue.created'),
    data: Schema.Struct({ id: Schema.String, title: Schema.String, number: Schema.Number, status: Schema.String }),
    workspaceId: Schema.String,
    projectId: Schema.String,
    timestamp: Schema.Number,
  }),
])
const normalClose = 1000
const startOfInbox = 0
const oneEvent = 1
const decode = (data: unknown): typeof frames.Type => {
  assert(Predicate.isString(data))
  const value: unknown = JSON.parse(data)
  assert(Schema.is(frames)(value))
  return value
}
type Frame = typeof frames.Type
const issueFrames = (values: string[]): Frame[] =>
  values.map((value) => decode(value)).filter((frame) => frame.type === 'issue.created')

class Receiver {
  private socket: WebSocket
  private inbox: string[] = []
  public constructor(socket: WebSocket) {
    this.socket = socket
    this.socket.addEventListener('message', (event) => {
      const value: unknown = event.data
      assert(Predicate.isString(value))
      this.inbox.push(value)
    })
    this.socket.accept()
  }
  public async exchange(message: object, type: 'pong' | 'subscribed'): Promise<Frame> {
    const response = Promise.withResolvers<Frame>()
    const accept = (event: MessageEvent): void => {
      const frame = decode(event.data)
      if (frame.type === type) {
        this.socket.removeEventListener('message', accept)
        response.resolve(frame)
      }
    }
    this.socket.addEventListener('message', accept)
    this.socket.send(JSON.stringify(message))
    return response.promise
  }
  public async untilCreations(count: number): Promise<Frame[]> {
    const seen: Frame[] = []
    const ready = Promise.withResolvers<Frame[]>()
    const accept = (event: MessageEvent): void => {
      const frame = decode(event.data)
      if (frame.type === 'issue.created') {
        seen.push(frame)
      }
      if (seen.length === count) {
        this.socket.removeEventListener('message', accept)
        ready.resolve(seen)
      }
    }
    this.socket.addEventListener('message', accept)
    return ready.promise
  }
  public async fence(): Promise<Frame[]> {
    await this.exchange({ action: 'ping' }, 'pong')
    return issueFrames(this.inbox.splice(startOfInbox))
  }
  public async close(): Promise<void> {
    const closed = Promise.withResolvers<CloseEvent>()
    this.socket.addEventListener('close', closed.resolve, { once: true })
    this.socket.close(normalClose, 'Done')
    const reply = await closed.promise
    assert.equal(reply.code, normalClose)
  }
}
const httpDisabled = 501
const httpUpgradeRequired = 426
const switchingProtocols = 101
const namespace = (): DurableObjectNamespace => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Native Vitest registers this extra namespace only in tests/native-workers/project.ts.
  const bindings = env as typeof env & { FIXTURE_WORKSPACE_HUB: DurableObjectNamespace }
  return bindings.FIXTURE_WORKSPACE_HUB
}
const NotifierUnavailable = Data.TaggedError('NotifierUnavailable')<{ message: string }>
const failedNamespace = (): DurableObjectNamespace =>
  new Proxy(namespace(), {
    get() {
      throw new NotifierUnavailable({ message: 'Disposable notification lookup failed' })
    },
  })
interface Fixture {
  base: Awaited<ReturnType<typeof seedProjectFixture>>
  binding: 'Undecided' | 'Disabled' | 'Enabled'
  filter: 'Closed' | typeof Topic.Type
  receiver?: Receiver
}
const open = async (fixture: Fixture, upgrade: boolean): Promise<string> => {
  const { token, slug } = fixture.base
  const headers = { ...authHeaders(token, slug), ...(upgrade ? { upgrade: 'websocket' } : undefined) }
  const ctx = createExecutionContext()
  const endpoint = upgrade ? `/api/workspaces/${slug}/realtime` : '/api/realtime'
  const request = new Request(`http://localhost${endpoint}`, { headers })
  const response = await apiWorker.fetch(
    request,
    { ...env, WORKSPACE_HUB: fixture.binding === 'Enabled' ? namespace() : undefined },
    ctx,
  )
  await waitOnExecutionContext(ctx)
  if (response.status === httpDisabled) {
    await expect(response.json()).resolves.toStrictEqual({
      error:
        'Realtime WebSockets are not enabled on this instance. Configure WORKSPACE_HUB in wrangler.toml to enable.',
    })
    return 'NotEnabled'
  }
  if (response.status === httpUpgradeRequired) {
    await expect(response.text()).resolves.toBe('Expected Upgrade: websocket')
    return 'UpgradeRequired'
  }
  assert.equal(response.status, switchingProtocols)
  assert(response.webSocket)
  fixture.receiver = new Receiver(response.webSocket)
  await expect(fixture.receiver.fence()).resolves.toStrictEqual([])
  fixture.filter = 'AllTopics'
  return 'Upgraded'
}
const subscribe = async (fixture: Fixture, to: typeof Topic.Type): Promise<string> => {
  assert(fixture.receiver)
  const ack = await fixture.receiver.exchange({ action: 'subscribe', eventTypes: topics[to] }, 'subscribed')
  assert(ack.type === 'subscribed')
  expect(ack.filters).toStrictEqual({ eventTypes: topics[to] })
  fixture.filter = to
  return 'Acknowledged'
}
const create = async (fixture: Fixture, transportOK: boolean): Promise<string> => {
  const { workspaceId, userId, projectId } = fixture.base
  const ctx = createFixtureServiceContext({ workspaceId, userId, role: 'owner' })
  const bound = fixture.binding === 'Enabled' ? namespace() : undefined
  const before = currentEpochSeconds()
  const result = await runTestEffect(
    createIssue(
      { ...ctx, workspaceHub: transportOK ? bound : failedNamespace() },
      { projectId, title: 'Notification candidate' },
    ),
  )
  const row = await env.DB.prepare('SELECT id,number,title,status FROM issues WHERE project_id=? AND id=?')
    .bind(projectId, result.id)
    .first()
  assert.isDefined(row)
  expect(row).toMatchObject({ id: result.id, number: result.number, title: 'Notification candidate' })
  const observed = (await fixture.receiver?.fence()) ?? []
  if (Array.isArrayEmpty(observed)) {
    return 'SavedWithoutFrame'
  }
  const [frame] = observed
  expect(observed).toHaveLength(oneEvent)
  expect(frame).toStrictEqual({ type: 'issue.created', timestamp: frame.timestamp, workspaceId, projectId, data: row })
  expect(frame.timestamp).toBeGreaterThanOrEqual(before)
  expect(frame.timestamp).toBeLessThanOrEqual(currentEpochSeconds())
  return 'Published'
}
const apply = async (fixture: Fixture, cmd: typeof Cmd.Type): Promise<string> => {
  switch (cmd.name) {
    case 'reset': {
      return 'Fixture'
    }
    case 'configure': {
      fixture.binding = cmd.params.on ? 'Enabled' : 'Disabled'
      return 'Ready'
    }
    case 'open': {
      return open(fixture, cmd.params.upgrade)
    }
    case 'subscribe': {
      return subscribe(fixture, cmd.params.to)
    }
    case 'createIssue': {
      return create(fixture, cmd.params.transportOK)
    }
    case 'ping': {
      assert(fixture.receiver)
      await expect(fixture.receiver.fence()).resolves.toStrictEqual([])
      return 'Pong'
    }
    case 'closeSocket': {
      assert(fixture.receiver)
      await fixture.receiver.close()
      fixture.receiver = undefined
      fixture.filter = 'Closed'
      return 'ClosedNormally'
    }
    default: {
      return assert.fail('Unknown realtime command')
    }
  }
}
const emit = (row: typeof Row.Type, actual: object): void => {
  // oxlint-disable-next-line no-console -- Only observations are handed to the external oracle, never fixture tokens.
  console.log(`PROJEKTOR_REALTIME ${JSON.stringify({ ...row, actual })}`)
}
describe('optional notification protocol', () => {
  test.for([...new Set(trace.map((row) => row.scenario))])('%s', async (scenario) => {
    expect.hasAssertions()
    const fixture: Fixture = {
      base: await seedProjectFixture({ role: 'owner' }),
      binding: 'Undecided',
      filter: 'Closed',
    }
    try {
      await runInOrder(
        trace.filter((row) => row.scenario === scenario),
        async (row) => {
          const last = await apply(fixture, row.action)
          const saved = await env.DB.prepare('SELECT COUNT(*) AS count FROM issues WHERE project_id=?')
            .bind(fixture.base.projectId)
            .first('count')
          assert(Predicate.isNumber(saved))
          emit(row, { last, saved, binding: fixture.binding, subscription: fixture.filter })
        },
      )
    } finally {
      await fixture.receiver?.close()
    }
  })
})

const burst = ['Independent A', 'Independent B']
const postIssue = async (fixture: Fixture, title: string): Promise<string> => {
  const { token, slug, projectId } = fixture.base
  const options = requestOptionsWithBody('POST', authHeaders(token, slug), JSON.stringify({ projectId, title }))
  const reply = await fetchNativeApi('http://localhost/api/issues', options)
  assert.strictEqual(reply.status, HTTP_CREATED)
  const created = await readNativeJson(reply, IdResponse)
  return created.id
}

describe('async REST publisher', () => {
  test('concurrent public REST creates reach the live subscriber with their own durable identities', async () => {
    const fixture: Fixture = { base: await seedProjectFixture({ role: 'owner' }), binding: 'Enabled', filter: 'Closed' }
    await open(fixture, true)
    assert(fixture.receiver)
    try {
      const notifications = fixture.receiver.untilCreations(burst.length)
      const results = await Promise.all(burst.map(async (title) => postIssue(fixture, title)))
      const arrived = await notifications
      const { results: stored } = await env.DB.prepare('SELECT id,number,title,status FROM issues WHERE project_id=?')
        .bind(fixture.base.projectId)
        .all()
      expect(stored).toHaveLength(burst.length)
      expect(new Set(results)).toStrictEqual(new Set(stored.map((issue) => issue.id)))
      const payloads = arrived.map((frame) => {
        assert(frame.type === 'issue.created')
        assert.equal(frame.workspaceId, fixture.base.workspaceId)
        assert.equal(frame.projectId, fixture.base.projectId)
        return frame.data
      })
      expect(new Set(payloads)).toStrictEqual(new Set(stored))
      await expect(fixture.receiver.fence()).resolves.toStrictEqual(arrived)
    } finally {
      await fixture.receiver.close()
    }
  })
})
