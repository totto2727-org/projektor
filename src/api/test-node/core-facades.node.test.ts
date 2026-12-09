import { makeRpcStub } from '@alchemy.run/cloudflare/Workers'
import { assert, describe, expect, it, onTestFinished, test, vi } from '@effect/vitest'
import { Cause, Effect, Exit, Result, Schema, pipe } from 'effect'
import { decodeCoreReply, makeCoreClient } from 'projektor/core-client'

import { ApiResults } from '#contracts/api-results.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { createTestDatabase } from '@/test/database.ts'

vi.doMock(import('#contracts/oauth-provider.ts'), () => ({
  oauthApi: () => {
    assert.fail('OAuth provider must not resolve before interactive authorization')
  },
}))

const { getIssue } = await import('#api/services/issues.ts')
const { makeApiDomainHandlers } = await import('#core/api/domain-operations.ts')
const { resetAuthCachesForTests } = await import('#services/authentication.ts')

const decodeBackfill = Schema.decodeUnknownResult(ApiResults.apiBackfillWikiLinks)
const decodeWorkflow = Schema.decodeUnknownResult(ApiResults.apiGetWorkflow)

const readCoreReply = async function readCoreReply<S extends Schema.Top & Readonly<{ DecodingServices: never }>>(
  schema: S,
  invocation: Effect.Effect<string, never, CorePlatformServices>,
): Promise<S['Type']> {
  return runTestEffect(decodeCoreReply(schema, invocation))
}

const PublicIssue = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  links: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
})

// These substitute bindings test adapter execution, not workerd/native binding acceptance.
interface IssueRpc {
  load: () => Effect.Effect<string>
}

const clientFor = function clientFor(wire: () => Promise<string>): IssueRpc {
  return makeRpcStub<IssueRpc>({ load: wire })
}

const issue = { id: 'issue', title: 'Public issue', links: [{ id: 'linked', title: 'Linked issue' }] }

interface FacadeFixture {
  database: ReturnType<typeof createTestDatabase>
  env: CoreEnvironment
  handlers: ReturnType<typeof makeApiDomainHandlers<never>>
  actor: { requestUrl: string; method: string; bearer: string }
}
const setupFacade = (): FacadeFixture => {
  const database = createTestDatabase()
  onTestFinished(() => {
    database.close()
    resetAuthCachesForTests()
  })

  database.sqlite.exec(`
        INSERT INTO users (id,email,name,created_at) VALUES ('facade-user','facade@example.test','Facade',1);
        INSERT INTO workspaces (id,name,slug,created_at) VALUES ('facade-workspace','Workspace','facade',1);
        INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('facade-workspace','facade-user','owner',1);
      `)
  const bearer = 'pk_facade-core'
  // SHA-256 test vector for pk_facade-core, computed independently of the production credential code.
  const hash = 'ad69996fbd87a15500eba389b937f519f0ade3f05e2d2d80df11e0e684970127'
  database.sqlite
    .prepare(`INSERT INTO api_tokens (id,user_id,workspace_id,token_hash,name,scopes,created_at)
        VALUES ('facade-token','facade-user','facade-workspace',?,'Test','["write"]',1)`)
    .run(hash)
  // SQLite and these partial binding substitutes are a local harness, not native Worker acceptance.
  const bindingFixture = {
    DB: database.db,
    KV: {
      // oxlint-disable-next-line unicorn/no-null -- Workers KV resolves a missing key to null on this authorization lookup.
      get: vi.fn<() => Promise<null>>().mockResolvedValue(null),
      put: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    },
    ENVIRONMENT: 'production',
    CF_ACCESS_TEAM_DOMAIN: '',
    CF_ACCESS_AUDIENCE: '',
  } satisfies Pick<CoreEnvironment, 'DB' | 'ENVIRONMENT' | 'CF_ACCESS_TEAM_DOMAIN' | 'CF_ACCESS_AUDIENCE'> & {
    KV: { get: () => Promise<null>; put: () => Promise<void> }
  }
  const env = bindingFixture as unknown as CoreEnvironment
  const handlers = makeApiDomainHandlers(Effect.succeed(env))
  const actor = { requestUrl: 'https://api.test/api/workspaces/facade', method: 'POST', bearer }
  return { database, env, handlers, actor }
}

describe('named Core authorization', () => {
  test('rejects bearer credentials for interactive token and connector controls', async () => {
    const { database, handlers, actor } = setupFacade()

    await expect(
      readCoreReply(
        ApiResults.apiCreateToken,
        handlers.apiCreateToken(actor, 'facade-workspace', { name: 'Forbidden' }),
      ),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      readCoreReply(ApiResults.apiRevokeToken, handlers.apiRevokeToken(actor, 'facade-workspace', 'facade-token')),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      readCoreReply(ApiResults.apiListConnectorGrants, handlers.apiListConnectorGrants(actor, 'facade-workspace')),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      readCoreReply(
        ApiResults.apiRevokeConnectorGrant,
        handlers.apiRevokeConnectorGrant(actor, 'facade-workspace', 'grant'),
      ),
    ).rejects.toMatchObject({ status: 403 })
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM api_tokens').get()?.count).toBe(1)
  })

  test('lets an interactive human create and revoke a scoped token', async () => {
    const { database, env, actor } = setupFacade()
    const humanHandlers = makeApiDomainHandlers(
      Effect.succeed({ ...env, ENVIRONMENT: 'development' as const, DEV_USER_EMAIL: 'facade@example.test' }),
    )
    const human = { requestUrl: actor.requestUrl, method: 'POST' }
    const created = await readCoreReply(
      ApiResults.apiCreateToken,
      humanHandlers.apiCreateToken(human, 'facade-workspace', { name: 'Human credential', scopes: ['read'] }),
    )

    expect(created.token).toMatch(/^pk_[a-f0-9]{64}$/u)
    expect(created).toStrictEqual({
      id: created.id,
      name: 'Human credential',
      scopes: ['read'],
      token: created.token,
    })

    const listed = await readCoreReply(ApiResults.apiListTokens, humanHandlers.apiListTokens(human, 'facade-workspace'))
    const listedCreated = listed.find((item) => item.id === created.id)
    assert.isDefined(listedCreated)

    expect(listedCreated).toStrictEqual({
      id: created.id,
      name: 'Human credential',
      scopes: ['read'],
      createdAt: listedCreated.createdAt,
    })
    await expect(
      readCoreReply(ApiResults.apiRevokeToken, humanHandlers.apiRevokeToken(human, 'facade-workspace', created.id)),
    ).resolves.toStrictEqual({ ok: true })
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM api_tokens').get()?.count).toBe(1)
  })

  test('reads workflows and confines token listings to the credential workspace', async () => {
    const { handlers, actor } = setupFacade()
    const workflow = await readCoreReply(ApiResults.apiGetWorkflow, handlers.apiGetWorkflow(actor))

    expect(workflow).toHaveProperty('version')
    await expect(
      readCoreReply(ApiResults.apiListTokens, handlers.apiListTokens(actor, 'another-workspace')),
    ).rejects.toMatchObject({ status: 403 })
  })

  test('rechecks workspace membership and bearer scope on each call', async () => {
    const { database, handlers, actor } = setupFacade()
    const playbooks = await readCoreReply(ApiResults.apiListPlaybooks, handlers.apiListPlaybooks(actor))

    expect(playbooks.length).toBeGreaterThan(0)

    database.sqlite.exec("UPDATE api_tokens SET scopes = '[]' WHERE id = 'facade-token'")

    await expect(readCoreReply(ApiResults.apiListPlaybooks, handlers.apiListPlaybooks(actor))).rejects.toMatchObject({
      status: 403,
    })

    database.sqlite.exec(
      "UPDATE api_tokens SET scopes = '[\"write\"]' WHERE id = 'facade-token'; DELETE FROM workspace_members WHERE workspace_id = 'facade-workspace'",
    )

    await expect(
      readCoreReply(ApiResults.apiListTokens, handlers.apiListTokens(actor, 'facade-workspace')),
    ).rejects.toMatchObject({ status: 403 })
    await expect(readCoreReply(ApiResults.apiListPlaybooks, handlers.apiListPlaybooks(actor))).resolves.toStrictEqual(
      playbooks,
    )
  })
})

describe('workflow and maintenance wire schemas', () => {
  test('preserves a supplied maintenance cursor and conditional workflow variants', () => {
    const backfill = { processed: 2, nextCursor: { updatedAt: 9, id: 'page' } }

    expect(decodeBackfill(backfill)).toStrictEqual(Result.succeed(backfill))

    const unchanged = { unchanged: true, version: 'current' }

    expect(decodeWorkflow(unchanged)).toStrictEqual(Result.succeed(unchanged))

    const full = { title: 'Workflow', description: 'Rules', content: 'Do work', version: 'current' }

    expect(decodeWorkflow(full)).toStrictEqual(Result.succeed(full))

    const missingWorkflowTitle = pipe(decodeWorkflow({ version: 'current' }), Result.flip, Result.getOrUndefined)

    expect(missingWorkflowTitle?.message).toContain('["title"]')

    const incompleteBackfillCursor = pipe(
      decodeBackfill({ ...backfill, nextCursor: { id: 'page' } }),
      Result.flip,
      Result.getOrUndefined,
    )

    expect(incompleteBackfillCursor?.message).toContain('["nextCursor"]["updatedAt"]')
  })
})

describe('issue facade dispatch', () => {
  it.effect('dispatches a concrete issue operation with the current actor and workspace only', () =>
    Effect.gen(function* () {
      expect.hasAssertions()

      const actor = { requestUrl: 'https://example.test/api/workspaces/team/issues/issue', method: 'GET' }
      const publicIssue = {
        id: 'issue',
        workspace_id: 'workspace',
        project_id: 'project',
        number: 1,
        title: 'Title',
        body: 'Body',
        status: 'todo',
        priority: 'high',
        labels: '["public"]',
        created_by_id: 'user',
        created_at: 1,
        updated_at: 2,
        needs_audit: false,
        project_key: 'PROJ',
        project_name: 'Project',
        rollup: { total: 1, byStatus: { todo: 1 }, done: 0, remaining: 1 },
        links: [
          {
            id: 'link',
            type: 'blocks',
            linkedIssueId: 'linked',
            linkedIssueTitle: 'Linked',
            linkedIssueNumber: 2,
            linkedIssueProjectKey: 'PROJ',
            linkedIssueStatusCategory: 'todo',
            createdById: 'user',
            createdAt: 1,
          },
        ],
        customFields: [{ key: 'scope', label: 'Scope', type: 'text', value: 'Public' }],
        url: '/workspaces/team/issues/PROJ-1',
      }
      const core = makeCoreClient({
        apiGetIssue: async (actualActor: unknown, workspaceId: unknown, input: unknown) => {
          expect({ actor: actualActor, workspaceId, input }).toStrictEqual({
            actor,
            input: { id: 'issue' },
            workspaceId: 'workspace',
          })

          return runTestEffect(coreReply('getIssue', ApiResults.apiGetIssue, Effect.succeed(publicIssue)))
        },
      })

      expect(
        yield* getIssue({ core, actor, workspaceId: 'workspace', userId: 'presentation-user' }, { id: 'issue' }),
      ).toStrictEqual(publicIssue)
    }),
  )
})

describe('domain result projection', () => {
  it.effect('preserves custom-field casing, options and internal metadata', () =>
    Effect.gen(function* () {
      const fields = [
        {
          id: 'field',
          workspaceId: 'workspace',
          key: 'size',
          label: 'Size',
          type: 'select',
          options: ['small', 'large'],
          createdAt: 1,
          isInternal: true,
        },
      ]
      const wire = coreReply('fields', ApiResults.apiListCustomFieldDefs, Effect.succeed(fields))

      expect(yield* decodeCoreReply(ApiResults.apiListCustomFieldDefs, wire)).toStrictEqual(fields)
    }),
  )

  it.effect('preserves displaced and reclaimed claim snapshots rather than just their paths', () =>
    Effect.gen(function* () {
      const snapshot = {
        id: 'claim',
        workspaceId: 'workspace',
        issueId: 'issue',
        path: 'src/file.ts',
        claimedAt: 1,
        releasedAt: 2,
        releaseReason: 'overridden',
        live: true,
      }
      const result = {
        created: [],
        overridden: [snapshot],
        reclaimed: [{ ...snapshot, releaseReason: 'expired', live: false }],
      }
      const wire = coreReply('claimFiles', ApiResults.apiClaimFiles, Effect.succeed(result))

      expect(yield* decodeCoreReply(ApiResults.apiClaimFiles, wire)).toStrictEqual(result)
    }),
  )

  it.effect('retains membership creation timestamps in the workspace catalog', () =>
    Effect.gen(function* () {
      const workspaces = [{ id: 'workspace', name: 'Workspace', slug: 'team', role: 'member', createdAt: 1 }]
      const wire = coreReply('listWorkspaces', ApiResults.apiListWorkspaces, Effect.succeed(workspaces))

      expect(yield* decodeCoreReply(ApiResults.apiListWorkspaces, wire)).toStrictEqual(workspaces)
    }),
  )

  it.effect('round trips a command that deliberately returns no data', () =>
    Effect.gen(function* () {
      expect(
        yield* decodeCoreReply(
          ApiResults.apiRevokeShareToken,
          coreReply('revokeShareToken', ApiResults.apiRevokeShareToken, Effect.void),
        ),
      ).toBeUndefined()
    }),
  )
})

describe('wiki tree validation', () => {
  const rootPage = {
    id: 'root',
    slug: 'root',
    title: 'Root',
    url: '/wiki/root',
  } satisfies Omit<(typeof ApiResults.apiGetWikiTree.Type)[number], 'children'>

  it.effect('preserves the complete recursive Wiki tree', () =>
    Effect.gen(function* () {
      const tree = [
        {
          ...rootPage,
          children: [{ id: 'child', slug: 'child', title: 'Child', url: '/wiki/child', type: 'guide', children: [] }],
        },
      ]
      const wire = coreReply('tree', ApiResults.apiGetWikiTree, Effect.succeed(tree))

      expect(yield* decodeCoreReply(ApiResults.apiGetWikiTree, wire)).toStrictEqual(tree)
    }),
  )

  it.effect('validates nested Wiki children instead of trusting the outer array', () =>
    Effect.gen(function* () {
      const page = { ...rootPage, children: [{ privateDiagnostic: 'not a page' }] }
      const wire = `{"_tag":"Success","success":[${JSON.stringify(page)}]}`
      const failure = yield* Effect.flip(decodeCoreReply(ApiResults.apiGetWikiTree, Effect.succeed(wire)))

      expect(failure).toHaveProperty('_tag', 'CorePublicError')
      expect(failure).toMatchObject({
        message: 'The Core service returned an invalid response.',
        status: 502,
      })
    }),
  )
})

describe('rPC transport and public errors', () => {
  it.effect('does not turn cancellation into an application or transport error', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(decodeCoreReply(PublicIssue, Effect.interrupt))

      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
    }),
  )

  it.effect('preserves the declared public success fields', () =>
    Effect.gen(function* () {
      const client = clientFor(async () => runTestEffect(coreReply('load', PublicIssue, Effect.succeed(issue))))

      expect(yield* decodeCoreReply(PublicIssue, client.load())).toStrictEqual(issue)
    }),
  )

  it.effect('rejects a success value that violates the operation output codec', () =>
    Effect.gen(function* () {
      const invalidIssue = { ...issue, links: 'private SQL' }
      const client = clientFor(
        vi.fn().mockResolvedValue(`{"_tag":"Success","success":${JSON.stringify(invalidIssue)}}`),
      )
      const failure = yield* Effect.flip(decodeCoreReply(PublicIssue, client.load()))

      expect(failure).toHaveProperty('_tag', 'CorePublicError')
      expect(failure).toMatchObject({
        message: 'The Core service returned an invalid response.',
        status: 502,
      })
    }),
  )

  it.effect('preserves selected public conflict details without reviving an original error', () =>
    Effect.gen(function* () {
      const failure = coreFailure(409, 'Revision changed', {
        kind: 'conflict',
        details: { currentRevisionId: 'revision', diff: 'public diff' },
        retryAfter: 4,
      })
      const client = clientFor(async () => runTestEffect(coreReply('update', PublicIssue, Effect.fail(failure))))
      const result = yield* Effect.flip(decodeCoreReply(PublicIssue, client.load()))

      expect(result).toHaveProperty('_tag', 'CorePublicError')
      expect(result).toMatchObject({
        status: 409,
        kind: 'conflict',
        message: 'Revision changed',
        details: { currentRevisionId: 'revision', diff: 'public diff' },
        retryAfter: 4,
        occurrenceId: failure.occurrenceId,
      })
      expect(result).not.toHaveProperty('originalError')
    }),
  )

  it.effect('sanitizes a transport failure instead of exposing native diagnostics', () =>
    Effect.gen(function* () {
      const client = clientFor(
        vi.fn().mockRejectedValue(new DOMException('private storage diagnostic', 'NetworkError')),
      )
      const result = yield* Effect.flip(decodeCoreReply(PublicIssue, client.load()))

      expect(result).toHaveProperty('_tag', 'CorePublicError')
      expect(result).toMatchObject({
        message: 'The Core service is temporarily unavailable.',
        status: 502,
      })
      expect(result).not.toHaveProperty('originalError')
    }),
  )

  it.effect('keeps concurrent contexts bound to their respective services', () =>
    Effect.gen(function* () {
      const first = clientFor(async () =>
        runTestEffect(coreReply('load', PublicIssue, Effect.succeed({ ...issue, id: 'first' }))),
      )
      const second = clientFor(async () =>
        runTestEffect(coreReply('load', PublicIssue, Effect.succeed({ ...issue, id: 'second' }))),
      )
      const concurrent = yield* Effect.all(
        [decodeCoreReply(PublicIssue, first.load()), decodeCoreReply(PublicIssue, second.load())],
        {
          concurrency: 'unbounded',
        },
      )

      expect(concurrent).toStrictEqual([
        { ...issue, id: 'first' },
        { ...issue, id: 'second' },
      ])
    }),
  )
})
