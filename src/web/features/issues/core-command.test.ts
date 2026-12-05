import { Iterable, Effect, Exit, Redacted, Schema } from 'effect'
import { Signature } from 'effect/crypto'
import { Jwk, Jwt } from 'effect/jose'
import { decodeCoreReply } from 'projektor/core-client'
import { afterEach, describe, expect, test } from 'vite-plus/test'

import { currentEpochSeconds } from '#contracts/time.ts'
import { CommandOkSchema } from '#core/web/command-contract.ts'
import type { BrowserCommand } from '#core/web/command-contract.ts'
import { makeWebCoreHandlers } from '#core/web/operations.ts'
import { runTestCrypto } from '#tests/run-crypto.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { browserRequest } from '@/core.ts'

import { issueDataFixture } from './test/data-fixture.ts'

const databases: ReturnType<typeof issueDataFixture>[] = []

const fixture = function fixture(): {
  database: ReturnType<typeof issueDataFixture>
  env: ReturnType<typeof issueDataFixture>['env']
  proof: BrowserCommand
  invoke: (input: BrowserCommand) => Promise<Exit.Exit<unknown, unknown>>
} {
  const database = issueDataFixture()
  databases.push(database)
  const { env } = database
  const handlers = makeWebCoreHandlers(Effect.succeed(env))
  const proof: BrowserCommand = {
    request: browserRequest(
      new Request('https://front.test/issues', { method: 'POST', headers: { origin: 'https://front.test' } }),
    ),
    workspaceSlug: 'workspace',
    projectId: 'project-a',
  }
  const invoke = async (input: BrowserCommand): Promise<Exit.Exit<unknown, unknown>> => {
    const reply = handlers.webUpdateIssue(input, 'issue-a', { title: 'From Core' })
    const decoded = decodeCoreReply(CommandOkSchema, reply)
    return runTestEffect(Effect.exit(decoded))
  }
  return { database, env, proof, invoke }
}

const AccessClaims = Schema.Struct({ email: Schema.String, aud: Schema.String, iss: Schema.String, exp: Schema.Int })
const ACCESS_TOKEN_LIFETIME_SECONDS = 300

const signedAccess = Effect.fn('signedAccess')(function* (email: string) {
  const kid = 'test-key'
  const keys = yield* Jwk.generateKeyPair({ algorithm: 'RS256', kid })
  const key = yield* Jwk.importPrivate(keys.privateKey, 'RS256')
  const claims = {
    email,
    aud: 'test-audience',
    iss: 'https://team.example.test',
    exp: currentEpochSeconds() + ACCESS_TOKEN_LIFETIME_SECONDS,
  }
  const token = yield* Jwt.sign(AccessClaims, claims, key, { kid })
  return { token: Redacted.value(token), jwk: keys.publicKey }
}, Effect.provide(Signature.layerWebCrypto))

describe('private browser command boundary', () => {
  afterEach(() => {
    Iterable.forEach(databases.splice(0), (database) => {
      database.close()
    })
  })

  test('accepts a cryptographically verified Access identity without development fallback', async () => {
    const { env, proof, invoke } = fixture()
    const signed = await runTestCrypto(signedAccess('user@example.test'))
    env.ENVIRONMENT = 'production'
    env.CF_ACCESS_TEAM_DOMAIN = 'team.example.test'
    env.CF_ACCESS_AUDIENCE = 'test-audience'
    await env.KV.put('cf-access-certs', JSON.stringify([signed.jwk]))
    const request = {
      ...proof.request,
      headers: [...proof.request.headers, ['Cf-Access-Jwt-Assertion', signed.token] as const],
    }
    expect(Exit.isSuccess(await invoke({ ...proof, request }))).toBe(true)
  })

  test.each([
    { kind: 'missing', environment: { ENVIRONMENT: 'production' }, headers: [] },
    { kind: 'bearer', environment: {}, headers: [['Authorization', 'Bearer pk_test']] },
    { kind: 'invalid-access', environment: {}, headers: [['Cf-Access-Jwt-Assertion', 'invalid-token']] },
    { kind: 'public-viewer', environment: { DEV_USER_EMAIL: 'public-viewer@projektor.local' }, headers: [] },
  ] satisfies {
    kind: string
    environment: Partial<ReturnType<typeof issueDataFixture>['env']>
    headers: [string, string][]
  }[])('rejects $kind browser provenance before a mutation', async ({ environment, headers }) => {
    const { env, proof, invoke, database } = fixture()
    Object.assign(env, environment)
    const request = { ...proof.request, headers: [...proof.request.headers, ...headers] }
    expect(Exit.isFailure(await invoke({ ...proof, request }))).toBe(true)
    expect(database.sqlite.prepare("SELECT title FROM issues WHERE id='issue-a'").get()).not.toMatchObject({
      title: 'From Core',
    })
  })

  test('persists the explicit authorized operation through the encoded boundary', async () => {
    const { database, proof, invoke } = fixture()
    expect(Exit.isSuccess(await invoke(proof))).toBe(true)
    expect(database.sqlite.prepare("SELECT title FROM issues WHERE id='issue-a'").get()).toMatchObject({
      title: 'From Core',
    })
  })

  test('rejects a forged cross-origin call without trusting frontend preflight', async () => {
    const { database, proof, invoke } = fixture()
    const result = await invoke({ ...proof, request: { ...proof.request, headers: [['origin', 'https://evil.test']] } })
    expect(Exit.isFailure(result)).toBe(true)
    expect(database.sqlite.prepare("SELECT title FROM issues WHERE id='issue-a'").get()).not.toMatchObject({
      title: 'From Core',
    })
  })

  test('rechecks the current identity and selected workspace inside Core', async () => {
    const { database, env, proof, invoke } = fixture()
    env.DEV_USER_EMAIL = 'not-a-member@example.test'
    expect(Exit.isFailure(await invoke(proof))).toBe(true)
    expect(database.sqlite.prepare("SELECT title FROM issues WHERE id='issue-a'").get()).not.toMatchObject({
      title: 'From Core',
    })
  })
})
