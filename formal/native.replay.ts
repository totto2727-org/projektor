import { Predicate, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedFixture, seedIssueFixture } from '#api/test/helpers.ts'
import { prepareStaleHeartbeat } from '#api/test/issue-lease-api-fixture.ts'
import { fetchNativeApi, fetchNativeMcpTool } from '#api/test/native-fetch.ts'
import {
  IdListResponse,
  IdResponse,
  parseNativeMcpText,
  readNativeJson,
  RpcTextResponse,
} from '#api/test/response-json.ts'
import { HTTP_OK, HTTP_CREATED, HTTP_NO_CONTENT, HTTP_NOT_FOUND, HTTP_CONFLICT } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { shareObservation, shareRequest, shareTitle } from './sharing.replay.ts'

const Caller = Schema.Literals(['Home', 'Away'])
const Action = Schema.Union([
  Schema.Struct({
    name: Schema.Literals(['reset', 'expire', 'heartbeat', 'finish', 'raceStart']),
    params: Schema.Struct({}),
  }),
  Schema.Struct({
    name: Schema.Literals(['start', 'download', 'removeObject']),
    params: Schema.Struct({ caller: Caller }),
  }),
  Schema.Struct({
    name: Schema.Literals(['mintShare', 'expireShare', 'revokeShare', 'getPublic']),
    params: Schema.Struct({}),
  }),
  Schema.Struct({ name: Schema.Literal('setArchive'), params: Schema.Struct({ enabled: Schema.Boolean }) }),
])
const Row = Schema.Struct({ ordinal: Schema.Number, scenario: Schema.String, action: Action })
const fileContent = 'Projektor conformance attachment\n'
const filePath = 'src/fixture-file.ts'

interface Fixture {
  workspaceId: string
  projectId: string
  issueId: string
  fileId: string
  headers: Record<typeof Caller.Type, ReturnType<typeof authHeaders>>
  sessionId?: string
}
const seed = async (): Promise<Fixture> => {
  const home = await seedIssueFixture({ role: 'owner', issueTitle: shareTitle })
  const away = await seedFixture({ role: 'owner' })
  const headers = { Home: authHeaders(home.token, home.slug), Away: authHeaders(away.token, away.workspace.slug) }
  const form = new FormData()
  form.set('file', new File([fileContent], 'fixture.txt', { type: 'text/plain' }))
  form.set('entityType', 'issue')
  form.set('entityId', home.issueId)
  const uploaded = await fetchNativeApi('http://localhost/api/files', {
    method: 'POST',
    body: form,
    headers: { Authorization: headers.Home.Authorization, 'X-Workspace-Slug': home.slug },
  })
  expect(uploaded.status).toBe(HTTP_CREATED)
  const { id: fileId } = await readNativeJson(uploaded, IdResponse)
  return { ...home, headers, fileId }
}

interface Options {
  method?: string
  body?: unknown
  caller?: typeof Caller.Type
}
const request = async (
  fixture: Fixture,
  path: string,
  { method = 'GET', body, caller = 'Home' }: Options = {},
): Promise<Response> =>
  fetchNativeApi(`http://localhost${path}`, {
    method,
    headers: fixture.headers[caller],
    body: Predicate.isNullish(body) ? undefined : JSON.stringify(body),
  })

const statuses = new Map([
  [HTTP_OK, 'Ok'],
  [HTTP_CREATED, 'Created'],
  [HTTP_NO_CONTENT, 'Removed'],
  [HTTP_NOT_FOUND, 'Missing'],
  [HTTP_CONFLICT, 'Conflict'],
])
const outcome = (response: Response): string =>
  statuses.get(response.status) ?? `Unexpected HTTP ${String(response.status)}`
const start = async (fixture: Fixture, name: string, caller: typeof Caller.Type): Promise<Response> =>
  request(fixture, '/api/agents/start-work', {
    method: 'POST',
    body: { name, issue: fixture.issueId, paths: [filePath] },
    caller,
  })
const StartResult = Schema.Struct({
  sessionId: Schema.String,
  lease: Schema.Struct({ issueId: Schema.String, agentSessionId: Schema.String }),
  claimedFiles: Schema.Array(Schema.Struct({ path: Schema.String })),
})
const remember = async (fixture: Fixture, response: Response): Promise<string> => {
  if (response.status === HTTP_CREATED) {
    const data = await readNativeJson(response, StartResult)
    expect(data.lease.issueId).toBe(fixture.issueId)
    expect(data.lease.agentSessionId).toBe(data.sessionId)
    expect(data.claimedFiles.map((item) => item.path)).toStrictEqual([filePath])
    fixture.sessionId = data.sessionId
  }
  return outcome(response)
}

const raceStart = async (fixture: Fixture): Promise<string> => {
  const results = await Promise.all([start(fixture, 'first', 'Home'), start(fixture, 'second', 'Home')])
  expect(results.map((response) => response.status).toSorted((left, right) => left - right)).toStrictEqual([
    HTTP_CREATED,
    HTTP_CONFLICT,
  ])
  const winner = results.find((response) => response.status === HTTP_CREATED)
  assert.isDefined(winner)
  await remember(fixture, winner)
  return 'OneWinner'
}
const apply = async (fixture: Fixture, action: typeof Action.Type): Promise<string> => {
  switch (action.name) {
    case 'mintShare':
    case 'expireShare':
    case 'revokeShare':
    case 'getPublic': {
      const reply = await shareRequest(fixture, action.name)
      return reply ? outcome(reply) : 'Fixture'
    }
    case 'reset': {
      return 'Fixture'
    }
    case 'start': {
      return remember(fixture, await start(fixture, 'worker', action.params.caller))
    }
    case 'raceStart': {
      return raceStart(fixture)
    }
    case 'expire': {
      assert.isDefined(fixture.sessionId)
      await prepareStaleHeartbeat(fixture.sessionId).run()
      return 'Fixture'
    }
    case 'heartbeat': {
      return outcome(await request(fixture, `/api/agents/${fixture.sessionId}/heartbeat`, { method: 'POST' }))
    }
    case 'finish': {
      return outcome(
        await request(fixture, '/api/agents/finish-work', {
          method: 'POST',
          body: {
            sessionId: fixture.sessionId,
            issue: fixture.issueId,
            status: 'done',
            completionReport: { summary: 'Complete', verification: 'Fixture' },
          },
        }),
      )
    }
    case 'setArchive': {
      return outcome(
        await request(fixture, `/api/projects/${fixture.projectId}`, {
          method: 'PATCH',
          body: { archived: action.params.enabled },
        }),
      )
    }
    case 'removeObject': {
      return outcome(
        await request(fixture, `/api/files/${fixture.fileId}`, { method: 'DELETE', caller: action.params.caller }),
      )
    }
    case 'download': {
      const response = await request(fixture, `/api/files/${fixture.fileId}`, { caller: action.params.caller })
      if (response.ok) {
        await expect(response.text()).resolves.toBe(fileContent)
      }
      return outcome(response)
    }
    default: {
      return assert.fail('Unexpected trace command')
    }
  }
}

const Agents = Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String, live: Schema.Boolean })) })
const Leases = Schema.Struct({
  items: Schema.Array(Schema.Struct({ issueId: Schema.String, agentSessionId: Schema.String, live: Schema.Boolean })),
})
const Claims = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ issueId: Schema.String, agentId: Schema.String, path: Schema.String, live: Schema.Boolean }),
  ),
})
const read = async <S extends Schema.Constraint>(fixture: Fixture, path: string, shape: S): Promise<S['Type']> => {
  const response = await request(fixture, path)
  assert.equal(response.status, HTTP_OK, path)
  return readNativeJson(response, shape)
}
const observe = async (fixture: Fixture): Promise<Record<string, string | boolean>> => {
  const filter = `?issueId=${fixture.issueId}&includeStale=true`
  const rpc = await fetchNativeMcpTool(
    fixture.workspaceId,
    { name: 'get_issue', arguments: { id: fixture.issueId, fields: ['id', 'status'] } },
    fixture.headers.Home,
  )
  assert.equal(rpc.status, HTTP_OK)
  const { result } = await readNativeJson(rpc, RpcTextResponse)
  const issue = parseNativeMcpText(
    result.content[0].text,
    Schema.Struct({ id: Schema.String, status: Schema.Literals(['backlog', 'done']) }),
  )
  assert.equal(issue.id, fixture.issueId)
  const [projects, all, agents, leases, claims, files, download] = await Promise.all([
    read(fixture, '/api/projects', IdListResponse),
    read(fixture, '/api/projects?includeArchived=true', IdListResponse),
    read(fixture, `/api/agents${filter}`, Agents),
    read(fixture, `/api/issue-leases${filter}`, Leases),
    read(fixture, `/api/file-claims${filter}`, Claims),
    read(fixture, `/api/files?entityType=issue&entityId=${fixture.issueId}`, IdListResponse),
    request(fixture, `/api/files/${fixture.fileId}`),
  ])
  assert.include(
    all.map((item) => item.id),
    fixture.projectId,
  )
  expect(agents.items.map((agent) => agent.id)).toStrictEqual(agents.items.length ? [fixture.sessionId] : [])
  const fresh = agents.items[0]?.live ?? false
  if (agents.items.length) {
    assert.equal(agents.items[0].id, fixture.sessionId)
  }
  expect(leases.items.map(({ issueId, agentSessionId, live }) => ({ issueId, agentSessionId, live }))).toStrictEqual(
    leases.items.length ? [{ issueId: fixture.issueId, agentSessionId: fixture.sessionId, live: fresh }] : [],
  )
  expect(claims.items.map(({ issueId, agentId, path, live }) => ({ issueId, agentId, path, live }))).toStrictEqual(
    claims.items.length ? [{ issueId: fixture.issueId, agentId: fixture.sessionId, path: filePath, live: fresh }] : [],
  )
  const objectPresent = files.some((file) => file.id === fixture.fileId)
  expect(download.status).toBe(objectPresent ? HTTP_OK : HTTP_NOT_FOUND)
  if (objectPresent) {
    await expect(download.text()).resolves.toBe(fileContent)
  }
  const idlePhase = issue.status === 'done' ? 'Finished' : 'Ready'
  return {
    ...(await shareObservation(fixture)),
    phase: agents.items.length ? 'Running' : idlePhase,
    archived: !projects.some((project) => project.id === fixture.projectId),
    fresh,
    leaseRow: Boolean(leases.items.length),
    pathRow: Boolean(claims.items.length),
    issueDone: issue.status === 'done',
    objectPresent,
  }
}

const capture = import.meta.glob<string>('./requests.tmp.ndjson', { eager: true, query: '?raw', import: 'default' })
const trace = capture['./requests.tmp.ndjson']
  .trim()
  .split('\n')
  .map((line) => {
    const row: unknown = JSON.parse(line)
    assert(Schema.is(Row)(row))
    return row
  })
describe('system conformance', () => {
  test.for([...new Set(trace.map((row) => row.scenario))])('%s', async (scenario, { onTestFinished }) => {
    expect.hasAssertions()
    const limit = env.RATE_LIMIT_API_MAX
    const publicLimit = env.RATE_LIMIT_AUTH_MAX
    env.RATE_LIMIT_API_MAX = '1000'
    env.RATE_LIMIT_AUTH_MAX = '1000'
    onTestFinished(() => {
      env.RATE_LIMIT_API_MAX = limit
      env.RATE_LIMIT_AUTH_MAX = publicLimit
    })
    const fixture = await seed()
    await runInOrder(
      trace.filter((step) => step.scenario === scenario),
      async (row) => {
        const observed = await apply(fixture, row.action)
        const actual = { ...(await observe(fixture)), outcome: observed }
        // oxlint-disable-next-line no-console -- Feed observations, never expected state, into the implementation-independent comparator.
        console.log(`PROJEKTOR_OBSERVED ${JSON.stringify({ ...row, actual })}`)
      },
    )
  })
})
