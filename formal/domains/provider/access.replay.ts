import { Array, Predicate, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { generateAccessSigningKeys, signTestJwt } from '#api/test/access-signing-fixture.ts'
import {
  configureCore,
  env,
  getCoreObservations,
  resetCoreAuthCaches,
  resetCoreObservations,
} from '#api/test/fixture-api.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import { ErrorMessageResponse, readNativeJson } from '#api/test/response-json.ts'
import { HTTP_OK, HTTP_SERVICE_UNAVAILABLE, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

const oneFixtureKey = 1
const uniqueIdentity = 1
const callsPerRequest = 1
const certs = 'cf-access-certs'
const domain = 'formal-access.invalid'
const audience = 'aggregate-provider-fixture'
const issuer = `https://${domain}`
const hourSeconds = 3600
const Key = Schema.Literals(['First', 'Second'])
const Login = Schema.Struct({ up: Schema.Boolean, readable: Schema.Boolean, writable: Schema.Boolean })
const Command = Schema.Union([
  Schema.Struct({ name: Schema.Literal('login'), params: Login }),
  Schema.Struct({ name: Schema.Literals(['reset', 'rotate', 'evictLocal', 'evictShared']) }),
])
const Row = Schema.Struct({ ordinal: Schema.Number, scenario: Schema.String, action: Command })
const User = Schema.Struct({ user: Schema.Struct({ id: Schema.String, email: Schema.String }) })
const raw = import.meta.glob<string>('./provider-requests.tmp.ndjson', {
  eager: true,
  query: '?raw',
  import: 'default',
})
const inputs = (): (typeof Row.Type)[] =>
  raw['./provider-requests.tmp.ndjson']
    .trim()
    .split('\n')
    .map((line) => {
      const value: unknown = JSON.parse(line)
      assert(Schema.is(Row)(value))
      return value
    })
interface Fixture {
  keys: Record<typeof Key.Type, Awaited<ReturnType<typeof generateAccessSigningKeys>>>
  current: { key: typeof Key.Type }
  userIds: Set<string>
  email: string
}
const fresh = async (): Promise<Fixture> => {
  const [First, Second, id] = await Promise.all([
    generateAccessSigningKeys(),
    generateAccessSigningKeys(),
    runTestEffect(fixtureUuid),
  ])
  const current: { key: typeof Key.Type } = { key: 'First' }
  return { keys: { First, Second }, current, email: `provider-${id}@example.invalid`, userIds: new Set<string>() }
}
const keysAtRest = async (fixture: Fixture): Promise<string> => {
  const keys = await env.KV.get<JsonWebKey[]>(certs, 'json')
  if (Predicate.isNullish(keys)) {
    return 'None'
  }
  assert.lengthOf(keys, oneFixtureKey)
  const [key] = keys
  const match = Object.entries(fixture.keys).find(
    ([, pair]) => pair.publicJwk.n === key.n && pair.publicJwk.e === key.e,
  )
  assert.isDefined(match)
  return match[0]
}
const identity = async (fixture: Fixture): Promise<boolean> => {
  const { results } = await env.DB.prepare('SELECT id FROM users WHERE email=?')
    .bind(fixture.email)
    .all<{ id: string }>()
  const stored = results.map(({ id }) => id)
  expect(stored).toStrictEqual([...fixture.userIds])
  return Array.isArrayNonEmpty(stored)
}
const login = async (fixture: Fixture, params: typeof Login.Type): Promise<string> => {
  const pair = fixture.keys[fixture.current.key]
  await configureCore({
    ...(params.up
      ? { FIXTURE_JWKS_BODY: JSON.stringify({ keys: [pair.publicJwk] }) }
      : { FIXTURE_JWKS_MODE: 'reject' }),
    ...(params.readable ? {} : { FIXTURE_AUTH_KV_GET_FAILURE: certs }),
    ...(params.writable ? {} : { FIXTURE_AUTH_KV_PUT_FAILURE: certs }),
  })
  const jwt = await signTestJwt(pair.privateKey, [
    ['exp', currentEpochSeconds() + hourSeconds],
    ['aud', audience],
    ['iss', issuer],
    ['email', fixture.email],
  ])
  const response = await fetchNativeApi('http://localhost/auth/me', { headers: { 'Cf-Access-Jwt-Assertion': jwt } })
  if (response.status === HTTP_OK) {
    const { user } = await readNativeJson(response, User)
    expect(user.email).toBe(fixture.email)
    fixture.userIds.add(user.id)
    expect(fixture.userIds.size).toBe(uniqueIdentity)
    return 'Accepted'
  }
  const body = await readNativeJson(response, ErrorMessageResponse)
  if (response.status === HTTP_SERVICE_UNAVAILABLE) {
    expect(body).toStrictEqual({ error: 'Authentication temporarily unavailable' })
    return 'Unavailable'
  }
  expect(response.status).toBe(HTTP_UNAUTHORIZED)
  expect(body).toStrictEqual({ error: 'Invalid Access token' })
  return 'Unconfirmed'
}
const apply = async (fixture: Fixture, cmd: typeof Command.Type): Promise<string> => {
  switch (cmd.name) {
    case 'reset': {
      await resetCoreAuthCaches()
      await env.KV.delete(certs)
      return 'Fixture'
    }
    case 'rotate': {
      fixture.current.key = 'Second'
      return 'Change'
    }
    case 'evictLocal': {
      await resetCoreAuthCaches()
      return 'Change'
    }
    case 'evictShared': {
      await env.KV.delete(certs)
      return 'Change'
    }
    case 'login': {
      return login(fixture, cmd.params)
    }
    default: {
      return assert.fail('Unknown provider action')
    }
  }
}
const emit = (row: object): void => {
  // oxlint-disable-next-line no-console -- Only normalized port metadata, never secrets or tokens, is sent to the external oracle.
  console.log(`PROJEKTOR_PROVIDER ${JSON.stringify(row)}`)
}
const step = async (fixture: Fixture, row: typeof Row.Type): Promise<void> => {
  await resetCoreObservations()
  const result = await apply(fixture, row.action)
  const calls = await getCoreObservations()
  const reads = calls.authCacheGets.filter((key) => key === certs)
  const puts = calls.authCachePuts.filter((key) => key === certs)
  assert.isAtMost(reads.length, callsPerRequest)
  assert.isAtMost(puts.length, callsPerRequest)
  assert.isAtMost(calls.jwksFetches.length, callsPerRequest)
  expect(calls.jwksFetches.filter((url) => url !== `${issuer}/cdn-cgi/access/certs`)).toStrictEqual([])
  const [shared, exists] = await Promise.all([keysAtRest(fixture), identity(fixture)])
  emit({
    ...row,
    actual: {
      identity: exists,
      published: fixture.current.key,
      shared,
      result,
      readKV: Array.isArrayNonEmpty(reads),
      putKV: Array.isArrayNonEmpty(puts),
      fetch: Array.isArrayNonEmpty(calls.jwksFetches),
    },
  })
}
describe('public key provider port', () => {
  test('handles provider and cache interruptions during ordinary signed logins', async () => {
    expect.hasAssertions()
    const fixture = await fresh()
    env.CF_ACCESS_TEAM_DOMAIN = domain
    env.CF_ACCESS_AUDIENCE = audience
    try {
      await runInOrder(inputs(), async (row) => step(fixture, row))
    } finally {
      await configureCore()
    }
  })
})
