import { describe, expect, test, vi } from 'vite-plus/test'

import { runInOrder } from '#tests/run-effect.ts'
import { actionFixture, formData } from '@/features/planning/action-test-fixture.ts'

// oxlint-disable-next-line vitest/prefer-import-in-mock -- The Node stub lacks workerd's RPC brand and protected ctx/env. Real OAuth helpers exercise KV.
vi.mock('cloudflare:workers', async () => import('#tests/node-worker-entrypoint.ts'))

const actions = await import('./actions.ts')
type Fixture = ReturnType<typeof actionFixture>
const workspace = { workspaceSlug: 'alpha' }
const group = { ...workspace, groupId: 'g1' }
const checkGrant = function checkGrant(testFixture: Fixture): void {
  expect(
    testFixture.sqlite.prepare("SELECT role FROM group_project_grants WHERE group_id='g1' AND project_id='p1'").get()
      ?.role,
  ).toBe('admin')
}
const generatedId: unknown = expect.any(String)
const numericExpiry: unknown = expect.any(Number)
const revealedToken: unknown = expect.stringMatching(/^pk_[0-9a-f]{64}$/u)
const cases: {
  label: string
  expectedValue?: () => unknown
  prepare?: (fixture: Fixture) => void
  invoke: (test: Fixture) => Promise<unknown>
  check: (test: Fixture) => void | Promise<void>
}[] = [
  {
    label: 'create group',
    expectedValue: () => ({ id: generatedId }),
    invoke: async (testFixture) =>
      testFixture.invoke(actions.createGroup, undefined, formData({ ...workspace, name: ' New team ' })),
    check: (testFixture) => {
      expect(testFixture.sqlite.prepare("SELECT name FROM user_groups WHERE name='New team'").get()?.name).toBe(
        'New team',
      )
    },
  },
  {
    label: 'rename group',
    invoke: async (testFixture) =>
      testFixture.invoke(actions.renameGroup, undefined, formData({ ...group, name: ' Renamed ' })),
    check: (testFixture) => {
      expect(testFixture.sqlite.prepare("SELECT name FROM user_groups WHERE id='g1'").get()?.name).toBe('Renamed')
    },
  },
  {
    label: 'save description',
    invoke: async (testFixture) =>
      testFixture.invoke(actions.describeGroup, undefined, formData({ ...group, description: ' ' })),
    check: (testFixture) => {
      expect(
        testFixture.sqlite.prepare("SELECT description FROM user_groups WHERE id='g1'").get()?.description,
      ).toBeNull()
    },
  },
  {
    label: 'delete group',
    invoke: async (testFixture) => testFixture.invoke(actions.deleteGroup, group),
    check: (testFixture) => {
      expect(testFixture.sqlite.prepare("SELECT id FROM user_groups WHERE id='g1'").get()).toBeUndefined()
      expect(
        testFixture.sqlite.prepare("SELECT group_id FROM user_group_members WHERE group_id='g1'").all(),
      ).toStrictEqual([])
    },
  },
  {
    label: 'add member',
    invoke: async (testFixture) =>
      testFixture.invoke(actions.addGroupMember, undefined, formData({ ...group, userId: 'u1' })),
    check: (testFixture) => {
      expect(
        testFixture.sqlite.prepare("SELECT user_id FROM user_group_members WHERE group_id='g1' AND user_id='u1'").get()
          ?.user_id,
      ).toBe('u1')
    },
  },
  {
    label: 'remove member',
    invoke: async (testFixture) => testFixture.invoke(actions.removeGroupMember, { ...group, userId: 'u2' }),
    check: (testFixture) => {
      expect(
        testFixture.sqlite.prepare("SELECT user_id FROM user_group_members WHERE group_id='g1' AND user_id='u2'").get(),
      ).toBeUndefined()
    },
  },
  {
    label: 'create/update grant',
    invoke: async (testFixture) =>
      testFixture.invoke(actions.setGroupGrant, { ...group, projectId: 'p1', role: 'admin' }),
    check: checkGrant,
  },
  {
    label: 'native create grant',
    invoke: async (testFixture) =>
      testFixture.invoke(actions.createGroupGrant, undefined, formData({ ...group, projectId: 'p1', role: 'admin' })),
    check: checkGrant,
  },
  {
    label: 'remove grant',
    prepare: (testFixture) => {
      testFixture.sqlite.exec("INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','p1','viewer')")
    },
    invoke: async (testFixture) => testFixture.invoke(actions.removeGroupGrant, { ...group, projectId: 'p1' }),
    check: (testFixture) => {
      expect(
        testFixture.sqlite
          .prepare("SELECT role FROM group_project_grants WHERE group_id='g1' AND project_id='p1'")
          .get(),
      ).toBeUndefined()
    },
  },
  {
    label: 'create/reveal token',
    expectedValue: () => ({
      expiresAt: numericExpiry,
      id: generatedId,
      name: 'Agent',
      scopes: ['read'],
      token: revealedToken,
    }),
    invoke: async (testFixture) =>
      testFixture.invoke(
        actions.createToken,
        undefined,
        formData({ ...workspace, name: ' Agent ', scope: 'read', expiry: '90' }),
      ),
    check: (testFixture) => {
      expect(
        testFixture.sqlite
          .prepare("SELECT name,scopes,user_id,workspace_id,expires_at FROM api_tokens WHERE name='Agent'")
          .get(),
      ).toMatchObject({
        expires_at: numericExpiry,
        name: 'Agent',
        scopes: '["read"]',
        user_id: 'u1',
        workspace_id: 'w1',
      })
    },
  },
  {
    label: 'revoke token',
    invoke: async (testFixture) => testFixture.invoke(actions.revokeToken, { ...workspace, tokenId: 't1' }),
    check: (testFixture) => {
      expect(testFixture.sqlite.prepare("SELECT id FROM api_tokens WHERE id='t1'").get()).toBeUndefined()
    },
  },
  {
    label: 'disconnect connector',
    invoke: async (testFixture) => testFixture.invoke(actions.disconnectConnector, { ...workspace, connectorId: 'c1' }),
    check: async (testFixture) => {
      await expect(testFixture.oauthKV.get('grant:u1:c1')).resolves.toBeNull()
      await expect(testFixture.oauthKV.get('token:u1:c1:secret')).resolves.toBeNull()
      await expect(testFixture.oauthKV.get('grant:u1:c2')).resolves.not.toBeNull()
      await expect(testFixture.oauthKV.get('grant:u2:c3')).resolves.not.toBeNull()
    },
  },
]
const grantCases = cases.filter((operation) => operation.label.includes('grant'))
const settingsFixture = function settingsFixture(origin = 'https://front.example'): Fixture {
  const testFixture = actionFixture(undefined, origin)
  testFixture.sqlite.exec(`
    INSERT INTO users (id,email,name,created_at) VALUES ('u2','member@example.test','Member',1);
    INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('w1','u2','member',1);
    INSERT INTO user_groups (id,workspace_id,name,description,created_at) VALUES ('g1','w1','Team','Existing',1);
    INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u2','u1',1);
    INSERT INTO api_tokens (id,workspace_id,user_id,name,token_hash,scopes,created_at) VALUES ('t1','w1','u1','Existing token','hash','["read"]',1);
  `)
  return testFixture
}
const memberFixture = function memberFixture(): Fixture {
  const testFixture = settingsFixture()
  testFixture.sqlite.exec("UPDATE workspace_members SET role='member' WHERE user_id='u1'")
  return testFixture
}
const seedConnectors = async function seedConnectors(testFixture: Fixture): Promise<void> {
  await runInOrder(
    [
      ['c1', 'u1', 'w1'],
      ['c2', 'u1', 'w2'],
      ['c3', 'u2', 'w1'],
    ],
    async ([id, userId, workspaceId]): Promise<void> => {
      await testFixture.oauthKV.put(
        `grant:${userId}:${id}`,
        JSON.stringify({
          id,
          userId,
          clientId: 'https://claude.ai',
          scope: ['projektor:read'],
          metadata: { workspaceId },
          createdAt: 1,
          expiresAt: 2_000_000_000,
        }),
      )
    },
  )
  await testFixture.oauthKV.put('token:u1:c1:secret', 'opaque-token')
}

describe('explicit settings ServerFns use real shared commands and authoritative scopes', () => {
  test('serializes a real command database failure without leaking driver details', async () => {
    const testFixture = settingsFixture()
    testFixture.sqlite.exec(
      "CREATE TRIGGER private_error BEFORE INSERT ON api_tokens BEGIN SELECT RAISE(ABORT, 'private driver detail'); END",
    )
    const result = await testFixture.invoke(
      actions.createToken,
      undefined,
      formData({ ...workspace, name: 'Agent', scope: 'read', expiry: '' }),
    )
    expect(result).toMatchObject({ ok: false, status: 500 })
    expect(JSON.stringify(result)).not.toContain('private driver detail')
    expect(testFixture.invalidated).toHaveBeenCalledOnce()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test.each(grantCases)('$label accepts archived owner targets outside the active catalog', async (operation) => {
    const testFixture = settingsFixture()
    testFixture.sqlite.exec("UPDATE projects SET archived_at=2 WHERE id='p1'")
    await expect(operation.invoke(testFixture)).resolves.toStrictEqual({ ok: true, value: { ok: true } })
    await operation.check(testFixture)
    expect(testFixture.transport).not.toHaveBeenCalled()
    expect(testFixture.invalidated).toHaveBeenCalledOnce()
  })

  test.each(grantCases)(
    '$label rejects foreign, missing and ungranted member targets before mutation',
    async (operation) => {
      expect.hasAssertions()
      const foreign = settingsFixture()
      foreign.sqlite.exec("UPDATE projects SET workspace_id='w2', archived_at=2 WHERE id='p1'")
      const missing = settingsFixture()
      missing.sqlite.exec("DELETE FROM projects WHERE id='p1'")
      const member = memberFixture()
      member.sqlite.exec("UPDATE projects SET archived_at=2 WHERE id='p1'")
      await runInOrder([foreign, missing, member], async (testFixture): Promise<void> => {
        await expect(operation.invoke(testFixture)).resolves.toMatchObject({ ok: false, status: 404 })
        expect(
          testFixture.sqlite
            .prepare("SELECT role FROM group_project_grants WHERE group_id='g1' AND project_id='p1'")
            .get(),
        ).toBeUndefined()
        expect(testFixture.transport).not.toHaveBeenCalled()
        expect(testFixture.invalidated).toHaveBeenCalledOnce()
      })
    },
  )

  test.each(grantCases)(
    '$label preserves archived granted-member visibility but shared commands enforce admin mutation',
    async (operation) => {
      const testFixture = memberFixture()
      testFixture.sqlite.exec(
        "UPDATE projects SET archived_at=2 WHERE id='p1'; INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1); INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','p1','viewer');",
      )
      await expect(operation.invoke(testFixture)).resolves.toMatchObject({ ok: false, status: 403 })
      expect(
        testFixture.sqlite
          .prepare("SELECT role FROM group_project_grants WHERE group_id='g1' AND project_id='p1'")
          .get()?.role,
      ).toBe('viewer')
      expect(testFixture.transport).not.toHaveBeenCalled()
      expect(testFixture.invalidated).toHaveBeenCalledOnce()
    },
  )

  test.each(cases)(
    '$label has concrete storage effects and invalidates canonical SSR views',
    async ({ prepare, expectedValue = () => ({ ok: true }), invoke, check }) => {
      const testFixture = settingsFixture()
      prepare?.(testFixture)
      await seedConnectors(testFixture)
      const result = await invoke(testFixture)
      expect(result).toStrictEqual({ ok: true, value: expectedValue() })
      await check(testFixture)
      expect(testFixture.transport).not.toHaveBeenCalled()
      expect(testFixture.invalidated).toHaveBeenCalledOnce()
    },
  )
})

describe('settings mutation authorization and validation', () => {
  test('rejects foreign workspace/project selection before any write', async () => {
    const testFixture = settingsFixture()
    await expect(
      testFixture.invoke(actions.createGroup, undefined, formData({ workspaceSlug: 'beta', name: 'Foreign team' })),
    ).resolves.toMatchObject({ ok: false, status: 403 })
    await expect(
      testFixture.invoke(actions.setGroupGrant, { ...group, projectId: 'foreign', role: 'member' }),
    ).resolves.toMatchObject({
      ok: false,
      status: 404,
    })
    expect(testFixture.sqlite.prepare("SELECT id FROM user_groups WHERE name='Foreign team'").get()).toBeUndefined()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('guards origin before revoking a token', async () => {
    const origin = settingsFixture('https://other.example')
    await expect(origin.invoke(actions.revokeToken, { ...workspace, tokenId: 't1' })).resolves.toMatchObject({
      ok: false,
      status: 403,
    })
    expect(origin.sqlite.prepare("SELECT id FROM api_tokens WHERE id='t1'").get()).toBeDefined()
    expect(origin.transport).not.toHaveBeenCalled()
    expect(origin.invalidated).toHaveBeenCalledOnce()
  })

  test('invalidates after a missing connector', async () => {
    const testFixture = settingsFixture()
    await expect(
      testFixture.invoke(actions.disconnectConnector, { ...workspace, connectorId: 'missing' }),
    ).resolves.toStrictEqual({
      message: 'Connector not found',
      ok: false,
      status: 404,
    })
    expect(testFixture.invalidated).toHaveBeenCalledOnce()
  })

  test('validates Effect fields and preserves concrete read/write token creation shapes', async () => {
    const testFixture = settingsFixture()
    await expect(
      testFixture.invoke(actions.createGroup, undefined, formData({ ...workspace, name: '  ' })),
    ).rejects.toHaveProperty('_tag', 'SchemaError')
    await expect(
      testFixture.invoke(
        actions.createToken,
        undefined,
        formData({ ...workspace, name: 'Agent', scope: 'read', expiry: '1.5' }),
      ),
    ).rejects.toHaveProperty('_tag', 'SchemaError')
    await expect(
      testFixture.invoke(
        actions.createToken,
        undefined,
        formData({ ...workspace, name: 'Writer', scope: 'readwrite', expiry: '' }),
      ),
      // oxlint-disable-next-line unicorn/no-null -- The token response encodes an unlimited lifetime as explicit JSON null.
    ).resolves.toMatchObject({ ok: true, value: { expiresAt: null, scopes: ['read', 'write'] } })
    expect(
      testFixture.sqlite.prepare("SELECT scopes,expires_at FROM api_tokens WHERE name='Writer'").get(),
    ).toMatchObject({
      // oxlint-disable-next-line unicorn/no-null -- SQLite stores non-expiring tokens with a NULL expiry.
      expires_at: null,
      scopes: '["read","write"]',
    })
    expect(testFixture.transport).not.toHaveBeenCalled()
  })
})

describe('credential ownership and authorization', () => {
  test('refuses workspace token minting by a real member', async () => {
    const testFixture = memberFixture()
    await expect(
      testFixture.invoke(
        actions.createToken,
        undefined,
        formData({ ...workspace, name: 'Denied', scope: 'read', expiry: '' }),
      ),
    ).resolves.toMatchObject({ ok: false, status: 403 })
    expect(testFixture.sqlite.prepare("SELECT id FROM api_tokens WHERE name='Denied'").get()).toBeUndefined()
  })

  test('refuses credential minting and connector revocation for the public viewer identity', async () => {
    const testFixture = actionFixture(undefined, 'https://front.example', {
      DEV_USER_EMAIL: 'public-viewer@projektor.local',
    })
    testFixture.sqlite.exec("UPDATE users SET email='public-viewer@projektor.local' WHERE id='u1'")
    await expect(
      testFixture.invoke(
        actions.createToken,
        undefined,
        formData({ ...workspace, name: 'Public token', scope: 'read', expiry: '' }),
      ),
    ).resolves.toMatchObject({ ok: false, status: 403 })
    await expect(
      testFixture.invoke(actions.disconnectConnector, { ...workspace, connectorId: 'c1' }),
    ).resolves.toMatchObject({
      ok: false,
      status: 403,
    })
    expect(testFixture.sqlite.prepare("SELECT id FROM api_tokens WHERE name='Public token'").get()).toBeUndefined()
    expect(testFixture.transport).not.toHaveBeenCalled()
  })

  test('cannot revoke a connector owned by another user or workspace', async () => {
    expect.hasAssertions()
    const testFixture = settingsFixture()
    await seedConnectors(testFixture)
    await runInOrder(['c2', 'c3'], async (connectorId): Promise<void> => {
      await expect(
        testFixture.invoke(actions.disconnectConnector, { ...workspace, connectorId }),
      ).resolves.toMatchObject({
        ok: false,
        status: 404,
      })
    })
    await expect(testFixture.oauthKV.get('grant:u1:c2')).resolves.not.toBeNull()
    await expect(testFixture.oauthKV.get('grant:u2:c3')).resolves.not.toBeNull()
  })
})
