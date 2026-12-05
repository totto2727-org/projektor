import { makeRpcStub } from '@alchemy.run/cloudflare/Workers'
import { Effect, Result, Schema, pipe } from 'effect'
import { makeCoreClient } from 'projektor/core-client'
import { assert, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'

import { getIssue } from '#api/services/issues.ts'
import { apiReply } from '#api/services/reply.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { makeApiDomainHandlers } from '#core/api/domain-operations.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { createTestDatabase } from '@/test/database.ts'

vi.mock(import('#contracts/oauth-provider.ts'), () => ({
  oauthApi: () => {
    assert.fail('OAuth provider must not resolve before interactive authorization')
  },
}))

const decodeBackfill = Schema.decodeUnknownResult(ApiResults.apiBackfillWikiLinks)
const decodeWorkflow = Schema.decodeUnknownResult(ApiResults.apiGetWorkflow)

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
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The handler factory accepts the full Worker environment. These cases use SQLite D1 and KV get/put only. Omitted R2 and OAuth KV must fail if accessed.
  const env = bindingFixture as unknown as CoreEnvironment
  const handlers = makeApiDomainHandlers(Effect.succeed(env))
  const actor = { requestUrl: 'https://api.test/api/workspaces/facade', method: 'POST', bearer }
  return { database, env, handlers, actor }
}

describe('named Core authorization', () => {
  test('rejects bearer credentials for interactive token and connector controls', async () => {
    const { database, handlers, actor } = setupFacade()
    await expect(
      apiReply(ApiResults.apiCreateToken, handlers.apiCreateToken(actor, 'facade-workspace', { name: 'Forbidden' })),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      apiReply(ApiResults.apiRevokeToken, handlers.apiRevokeToken(actor, 'facade-workspace', 'facade-token')),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      apiReply(ApiResults.apiListConnectorGrants, handlers.apiListConnectorGrants(actor, 'facade-workspace')),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      apiReply(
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
    const created = await apiReply(
      ApiResults.apiCreateToken,
      humanHandlers.apiCreateToken(human, 'facade-workspace', { name: 'Human credential', scopes: ['read'] }),
    )
    expect(created.expiresAt).toBeNull()
    expect(created).toMatchObject({ name: 'Human credential', scopes: ['read'] })
    expect(created.token).toMatch(/^pk_[a-f0-9]{64}$/u)
    await expect(
      apiReply(ApiResults.apiRevokeToken, humanHandlers.apiRevokeToken(human, 'facade-workspace', created.id)),
    ).resolves.toStrictEqual({ ok: true })
    expect(database.sqlite.prepare('SELECT count(*) AS count FROM api_tokens').get()?.count).toBe(1)
  })

  test('reads workflows and confines token listings to the credential workspace', async () => {
    const { handlers, actor } = setupFacade()
    const workflow = await apiReply(ApiResults.apiGetWorkflow, handlers.apiGetWorkflow(actor, {}))
    expect(workflow).toHaveProperty('version')
    await expect(
      apiReply(ApiResults.apiListTokens, handlers.apiListTokens(actor, 'another-workspace')),
    ).rejects.toMatchObject({ status: 403 })
  })

  test('rechecks workspace membership and bearer scope on each call', async () => {
    const { database, handlers, actor } = setupFacade()
    const playbooks = await apiReply(ApiResults.apiListPlaybooks, handlers.apiListPlaybooks(actor))
    expect(playbooks.length).toBeGreaterThan(0)
    database.sqlite.exec("UPDATE api_tokens SET scopes = '[]' WHERE id = 'facade-token'")
    await expect(apiReply(ApiResults.apiListPlaybooks, handlers.apiListPlaybooks(actor))).rejects.toMatchObject({
      status: 403,
    })
    database.sqlite.exec(
      "UPDATE api_tokens SET scopes = '[\"write\"]' WHERE id = 'facade-token'; DELETE FROM workspace_members WHERE workspace_id = 'facade-workspace'",
    )
    await expect(
      apiReply(ApiResults.apiListTokens, handlers.apiListTokens(actor, 'facade-workspace')),
    ).rejects.toMatchObject({ status: 403 })
    await expect(apiReply(ApiResults.apiListPlaybooks, handlers.apiListPlaybooks(actor))).resolves.toStrictEqual(
      playbooks,
    )
  })
})

describe('workflow and maintenance wire schemas', () => {
  test('preserves maintenance cursor compatibility and conditional workflow variants', () => {
    const backfill = { processed: 2, pagesProcessed: 2, nextCursor: { updatedAt: 9, id: 'page' } }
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
  test('dispatches a concrete issue operation with the current actor and workspace only', async () => {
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
      // oxlint-disable-next-line unicorn/no-null -- An unassigned issue must round-trip with the assignee_id key present.
      assignee_id: null,
      labels: '["public"]',
      // oxlint-disable-next-line unicorn/no-null -- A top-level issue has an explicit null parent_id in the Core response.
      parent_id: null,
      // oxlint-disable-next-line unicorn/no-null -- The detail codec requires type_id even for an issue without a task type.
      type_id: null,
      // oxlint-disable-next-line unicorn/no-null -- The legacy issue status is present while its workflow status ID is unset.
      status_id: null,
      // oxlint-disable-next-line unicorn/no-null -- The status category is null when the issue has no joined workflow status.
      status_category: null,
      // oxlint-disable-next-line unicorn/no-null -- Issues outside a sprint retain the nullable sprint_id key.
      sprint_id: null,
      created_by_id: 'user',
      // oxlint-disable-next-line unicorn/no-null -- Older issues can omit author attribution in storage and return null author_kind over RPC.
      author_kind: null,
      created_at: 1,
      updated_at: 2,
      // oxlint-disable-next-line unicorn/no-null -- An unfinished issue returns a nullable completion timestamp.
      completed_at: null,
      needs_audit: false,
      project_key: 'PROJ',
      project_name: 'Project',
      // oxlint-disable-next-line unicorn/no-null -- The task type join returns a null key for an untyped issue.
      type_key: null,
      // oxlint-disable-next-line unicorn/no-null -- The task type join returns a null name for an untyped issue.
      type_name: null,
      // oxlint-disable-next-line unicorn/no-null -- The workflow status join returns a null key for this legacy issue.
      status_key: null,
      // oxlint-disable-next-line unicorn/no-null -- The workflow status join returns a null display name for this legacy issue.
      status_name: null,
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
    await expect(
      getIssue({ core, actor, workspaceId: 'workspace', userId: 'presentation-user' }, { id: 'issue' }),
    ).resolves.toStrictEqual(publicIssue)
  })
})

describe('domain result projection', () => {
  test('preserves custom-field casing, options and internal metadata', async () => {
    const fields = [
      {
        id: 'field',
        workspaceId: 'workspace',
        // oxlint-disable-next-line unicorn/no-null -- A workspace-wide custom-field definition carries a null projectId in the result.
        projectId: null,
        key: 'size',
        label: 'Size',
        type: 'select',
        options: ['small', 'large'],
        createdAt: 1,
        isInternal: true,
      },
    ]
    const wire = coreReply('fields', ApiResults.apiListCustomFieldDefs, Effect.succeed(fields))
    await expect(apiReply(ApiResults.apiListCustomFieldDefs, wire)).resolves.toStrictEqual(fields)
  })

  test('preserves displaced and reclaimed claim snapshots rather than just their paths', async () => {
    const snapshot = {
      id: 'claim',
      workspaceId: 'workspace',
      issueId: 'issue',
      // oxlint-disable-next-line unicorn/no-null -- A claim without an agent retains the explicit agentId field in the reclaimed and overridden snapshots.
      agentId: null,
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
    await expect(apiReply(ApiResults.apiClaimFiles, wire)).resolves.toStrictEqual(result)
  })

  test('retains membership creation timestamps in the workspace catalog', async () => {
    const workspaces = [{ id: 'workspace', name: 'Workspace', slug: 'team', role: 'member', createdAt: 1 }]
    const wire = coreReply('listWorkspaces', ApiResults.apiListWorkspaces, Effect.succeed(workspaces))
    await expect(apiReply(ApiResults.apiListWorkspaces, wire)).resolves.toStrictEqual(workspaces)
  })

  test('round trips a command that deliberately returns no data', async () => {
    await expect(
      apiReply(
        ApiResults.apiRevokeShareToken,
        coreReply('revokeShareToken', ApiResults.apiRevokeShareToken, Effect.void),
      ),
    ).resolves.toBeUndefined()
  })
})

describe('wiki tree validation', () => {
  const rootPage = {
    id: 'root',
    slug: 'root',
    title: 'Root',
    url: '/wiki/root',
    // oxlint-disable-next-line unicorn/no-null -- Both tree cases require a valid untyped Wiki root so validation can reach the supplied children.
    type: null,
  } satisfies Omit<(typeof ApiResults.apiGetWikiTree.Type)[number], 'children'>

  test('preserves the complete recursive Wiki tree', async () => {
    const tree = [
      {
        ...rootPage,
        children: [{ id: 'child', slug: 'child', title: 'Child', url: '/wiki/child', type: 'guide', children: [] }],
      },
    ]
    const wire = coreReply('tree', ApiResults.apiGetWikiTree, Effect.succeed(tree))
    await expect(apiReply(ApiResults.apiGetWikiTree, wire)).resolves.toStrictEqual(tree)
  })

  test('validates nested Wiki children instead of trusting the outer array', async () => {
    const wire = JSON.stringify({
      // oxlint-disable-next-line rules/require-tagged-data -- Use the wire success discriminator so the decoder reaches the invalid nested Wiki child.
      _tag: 'Success',
      success: [
        {
          ...rootPage,
          children: [{ privateDiagnostic: 'not a page' }],
        },
      ],
    })
    const operation = apiReply(ApiResults.apiGetWikiTree, Effect.succeed(wire))
    await expect(operation).rejects.toHaveProperty('_tag', 'CorePublicError')
    await expect(operation).rejects.toMatchObject({
      message: 'The Core service returned an invalid response.',
      status: 502,
    })
  })
})

describe('rPC transport and public errors', () => {
  test('does not turn cancellation into an application or transport error', async () => {
    await expect(apiReply(PublicIssue, Effect.interrupt)).rejects.not.toHaveProperty('_tag', 'CorePublicError')
  })

  test('preserves the declared public success fields', async () => {
    const client = clientFor(async () => runTestEffect(coreReply('load', PublicIssue, Effect.succeed(issue))))
    await expect(apiReply(PublicIssue, client.load())).resolves.toStrictEqual(issue)
  })

  test('rejects a success value that violates the operation output codec', async () => {
    const client = clientFor(
      vi.fn().mockResolvedValue(
        // oxlint-disable-next-line rules/require-tagged-data -- Supply a wire success containing invalid issue links independently of the issue codec.
        JSON.stringify({ _tag: 'Success', success: { ...issue, links: 'private SQL' } }),
      ),
    )
    const operation = apiReply(PublicIssue, client.load())
    await expect(operation).rejects.toHaveProperty('_tag', 'CorePublicError')
    await expect(operation).rejects.toMatchObject({
      message: 'The Core service returned an invalid response.',
      status: 502,
    })
  })

  test('preserves selected public conflict details without reviving an original error', async () => {
    const failure = coreFailure(409, 'Revision changed', {
      kind: 'conflict',
      details: { currentRevisionId: 'revision', diff: 'public diff' },
      retryAfter: 4,
    })
    const client = clientFor(async () => runTestEffect(coreReply('update', PublicIssue, Effect.fail(failure))))
    const operation = apiReply(PublicIssue, client.load())
    await expect(operation).rejects.toHaveProperty('_tag', 'CorePublicError')
    await expect(operation).rejects.toMatchObject({
      status: 409,
      kind: 'conflict',
      message: 'Revision changed',
      details: { currentRevisionId: 'revision', diff: 'public diff' },
      retryAfter: 4,
      occurrenceId: failure.occurrenceId,
    })
    await expect(apiReply(PublicIssue, client.load())).rejects.not.toHaveProperty('originalError')
  })

  test('sanitizes a transport failure instead of exposing native diagnostics', async () => {
    const client = clientFor(vi.fn().mockRejectedValue(new DOMException('private storage diagnostic', 'NetworkError')))
    const operation = apiReply(PublicIssue, client.load())
    await expect(operation).rejects.toHaveProperty('_tag', 'CorePublicError')
    await expect(operation).rejects.toMatchObject({
      message: 'The Core service is temporarily unavailable.',
      status: 502,
    })
    await expect(apiReply(PublicIssue, client.load())).rejects.not.toHaveProperty('originalError')
  })

  test('keeps concurrent contexts bound to their respective services', async () => {
    const first = clientFor(async () =>
      runTestEffect(coreReply('load', PublicIssue, Effect.succeed({ ...issue, id: 'first' }))),
    )
    const second = clientFor(async () =>
      runTestEffect(coreReply('load', PublicIssue, Effect.succeed({ ...issue, id: 'second' }))),
    )
    const concurrent = Promise.all([apiReply(PublicIssue, first.load()), apiReply(PublicIssue, second.load())])
    await expect(concurrent).resolves.toStrictEqual([
      { ...issue, id: 'first' },
      { ...issue, id: 'second' },
    ])
  })
})
