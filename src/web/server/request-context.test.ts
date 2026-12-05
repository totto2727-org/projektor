import type { D1Database } from '@cloudflare/workers-types'
import { Predicate } from 'effect'
import { assert, afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { resetProvisioningCacheForTests } from '#commands/provisioning.ts'
import { visibleProjectPredicate } from '#core/web/data-context.ts'
import { decodeAuthSession, decodeProjectCatalog, readProjectHint, resolveScope } from '#core/web/scope.ts'
import type { AuthSession, ProjectSummary, RequestScope } from '#core/web/scope.ts'
import { schema } from '#db'
import { listProjects } from '#services'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import type { BrowserAuthEnvironment } from '#services/authentication.ts'
import { parseStoredJson } from '#tests/kv-json.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { createTestDatabase } from '@/test/database.ts'

import { loadRequestScope } from './request-context.ts'
import { testEnvironment } from './test/resources.ts'

const session: AuthSession = {
  user: { id: 'user-a', email: 'a@example.test', name: 'A' },
  workspaces: [
    { id: 'workspace-a', slug: 'alpha', name: 'Alpha', role: 'member' },
    { id: 'workspace-b', slug: 'beta', name: 'Beta', role: 'viewer' },
  ],
}

const project: ProjectSummary = {
  id: 'project-a',
  key: 'ALPHA',
  slug: 'alpha-project',
  name: 'Project A',
  workspace_id: 'workspace-a',
  workspace_slug: 'alpha',
  workspace_name: 'Alpha',
  open_issue_count: 3,
  backlog_issue_count: 1,
  created_at: 1,
  updated_at: 2,
}
const otherProject: ProjectSummary = {
  ...project,
  id: 'project-b',
  key: 'BETA',
  slug: 'beta-project',
  workspace_id: 'workspace-b',
  workspace_slug: 'beta',
  workspace_name: 'Beta',
}
const projects = [project, otherProject]
const page = (path: string): URL => new URL(path, 'https://front.example.test')

describe('request scope selection', () => {
  test.each(['/', '/my-issues', '/settings/groups', '/settings/tokens'])(
    'does not require a project or choose a default tenant on %s',
    (path) => {
      expect(resolveScope(session, projects, { url: page(path) }).selection).toStrictEqual({ kind: 'global' })
    },
  )

  test.each(['project-a', 'ALPHA', 'alpha-project'])(
    'resolves explicit project %s from its authenticated catalog',
    (hint) => {
      expect(resolveScope(session, projects, { url: page(`/issues?projectId=${hint}`) }).selection).toStrictEqual({
        kind: 'project',
        project,
        workspace: session.workspaces[0],
      })
    },
  )

  test('uses a membership-only workspace without needing a project', () => {
    expect(
      resolveScope(session, projects, {
        url: page('/settings/groups?workspace=beta'),
        options: {
          requireWorkspace: true,
        },
      }).selection,
    ).toStrictEqual({
      kind: 'workspace',
      workspace: session.workspaces[1],
    })
  })

  test('does not pick the first of multiple workspaces or projects', () => {
    expect(
      resolveScope(session, projects, { url: page('/settings/groups'), options: { requireWorkspace: true } }).selection,
    ).toStrictEqual({
      kind: 'selection-required',
      reason: 'ambiguous',
      target: 'workspace',
    })
    expect(
      resolveScope(session, projects, { url: page('/projects/view'), options: { requireProject: true } }).selection,
    ).toStrictEqual({
      kind: 'selection-required',
      reason: 'ambiguous',
      target: 'project',
    })
  })

  test('distinguishes empty selection from ambiguity', () => {
    const noMemberships = { ...session, workspaces: [] }
    expect(
      resolveScope(noMemberships, [], { url: page('/settings/groups'), options: { requireWorkspace: true } }).selection,
    ).toStrictEqual({
      kind: 'selection-required',
      reason: 'empty',
      target: 'workspace',
    })
    expect(
      resolveScope(noMemberships, [], { url: page('/issues'), options: { requireProject: true } }).selection,
    ).toStrictEqual({
      kind: 'selection-required',
      reason: 'empty',
      target: 'project',
    })
  })

  test('selects a unique required project, but not for a global page', () => {
    expect(
      resolveScope(session, [project], { url: page('/projects/view'), options: { requireProject: true } }).selection,
    ).toMatchObject({
      kind: 'project',
      project,
    })
    expect(resolveScope(session, [project], { url: page('/') }).selection).toStrictEqual({ kind: 'global' })
  })
})

describe('request scope access boundaries', () => {
  test('fails closed on unknown workspace or contradictory project/workspace', () => {
    expect(() => resolveScope(session, projects, { url: page('/settings/groups?workspace=missing') })).toThrow(
      'Selected workspace is not accessible.',
    )
    expect(() => resolveScope(session, projects, { url: page('/issues?projectId=project-a&workspace=beta') })).toThrow(
      'Selected project is not accessible.',
    )
  })

  test('does not trust a catalog project without the matching current membership', () => {
    expect(() =>
      resolveScope({ ...session, workspaces: [] }, projects, { url: page('/issues?projectId=project-a') }),
    ).toThrow('Selected project is not accessible.')
  })

  test('requires selection when project keys collide across workspaces', () => {
    const collision = { ...otherProject, key: 'ALPHA' }
    expect(resolveScope(session, [project, collision], { url: page('/issues?project=ALPHA') }).selection).toStrictEqual(
      {
        kind: 'selection-required',
        reason: 'ambiguous',
        target: 'project',
      },
    )
    expect(
      resolveScope(session, [project, collision], { url: page('/issues?project=ALPHA&workspace=beta') }).selection,
    ).toMatchObject({ kind: 'project', project: collision })
  })
})

describe('request scope route hints', () => {
  test.each(['/issues/view?id=entity', '/wiki/view?id=entity', '/feedback/view?id=entity'])(
    'does not reinterpret entity id on %s as a project',
    (path) => {
      expect(readProjectHint(page(path))).toBeUndefined()
    },
  )

  test('reads legacy query ids and accepts project identity supplied by the framework route', () => {
    expect(readProjectHint(page('/projects/view?id=project-a'))).toBe('project-a')
    expect(readProjectHint(page('/projects/view/alpha-project/'))).toBeUndefined()
    expect(
      resolveScope(session, projects, {
        url: page('/projects/view/alpha-project'),
        options: {
          projectHint: 'alpha-project',
        },
      }).selection,
    ).toMatchObject({ kind: 'project', project })
    expect(readProjectHint(page('/projects/alpha-project/issues/12/title'))).toBeUndefined()
  })

  test('rejects conflicting repeated hints without parsing path encoding again', () => {
    expect(() => readProjectHint(page('/issues?projectId=a&projectId=b'))).toThrow('Ambiguous projectId parameter.')
    expect(readProjectHint(page('/projects/%E0%A4/issues/12/title'))).toBeUndefined()
  })
})
interface ScopeLoaderFixture extends Pick<ReturnType<typeof createTestDatabase>, 'db' | 'sqlite'> {
  catalogReads: () => number
  env: BrowserAuthEnvironment
  externalFetch: ReturnType<typeof vi.fn<typeof fetch>>
  load: (request?: Request, database?: D1Database) => Promise<RequestScope>
  prepare: ReturnType<typeof vi.fn>
}

interface ScopeLoaderTestContext {
  closeDatabase?: () => void
  restoreFetch?: () => void
  scopeFixture: ScopeLoaderFixture
}

const verifyPreAuthRejection = async function verifyPreAuthRejection(
  { externalFetch, load, prepare }: ScopeLoaderFixture,
  authorization: string,
): Promise<void> {
  const operation = load(new Request(page('/'), { headers: { authorization, 'cf-access-jwt-assertion': 'access' } }))
  await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
  await expect(operation).rejects.toMatchObject({ status: 403 })
  expect(externalFetch).not.toHaveBeenCalled()
  expect(prepare).not.toHaveBeenCalled()
}

const createScopeEnvironment = function createScopeEnvironment(db: D1Database): BrowserAuthEnvironment {
  const cache = new Map<string, string>()
  return {
    DB: db,
    KV: {
      // oxlint-disable-next-line typescript/require-await -- KVNamespace.get is Promise-based; this in-memory adapter reads its Map synchronously.
      get: async (key: string, type?: string) => {
        const value = cache.get(key)
        if (Predicate.isNullish(value)) {
          // oxlint-disable-next-line unicorn/no-null -- Missing KV entries use the native null result required by the binding contract.
          return null
        }
        if (type === 'json') {
          return parseStoredJson(value)
        }
        return value
      },
      // oxlint-disable-next-line typescript/require-await -- KVNamespace.put is Promise-based; this in-memory adapter stores values synchronously.
      put: async (key: string, value: string) => {
        cache.set(key, value)
      },
    } as unknown as KVNamespace,
    ENVIRONMENT: 'development',
    DEV_USER_EMAIL: session.user.email,
    CF_ACCESS_TEAM_DOMAIN: 'team.example.test',
    CF_ACCESS_AUDIENCE: 'audience',
    DEFAULT_WORKSPACE_SLUG: 'alpha',
  }
}

const setupScopeLoader = function setupScopeLoader(context: ScopeLoaderTestContext): void {
  resetAuthCachesForTests()
  resetProvisioningCacheForTests()
  const { db, sqlite } = createTestDatabase()
  context.closeDatabase = () => {
    sqlite.close()
  }
  const prepare = vi.spyOn(db, 'prepare')
  const env = createScopeEnvironment(db)
  sqlite.exec(`
      INSERT INTO users (id,email,name,created_at) VALUES ('user-a','a@example.test','A',1);
      INSERT INTO workspaces (id,name,slug,created_at) VALUES
        ('workspace-a','Alpha','alpha',1), ('workspace-b','Beta','beta',1), ('workspace-c','Hidden','hidden',1);
      INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES
        ('workspace-a','user-a','member',1), ('workspace-b','user-a','viewer',1);
      INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES
        ('project-a','workspace-a','Project A','ALPHA','alpha-project',1,2),
        ('project-b','workspace-b','Project B','BETA','beta-project',1,2),
        ('project-hidden','workspace-a','No Grant','SECRET','secret',1,2),
        ('project-other-tenant','workspace-c','Hidden','OTHER','other',1,2);
      INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('group-a','workspace-a','Readers',1);
      INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('group-a','user-a','user-a',1);
      INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('group-a','project-a','viewer');
    `)
  // oxlint-disable-next-line rules/require-tagged-error -- Native fetch rejects ordinary Error values; the fixture detects any unexpected network path.
  const externalFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external/API fetch'))
  context.restoreFetch = () => {
    externalFetch.mockRestore()
  }
  context.scopeFixture = {
    catalogReads() {
      return prepare.mock.calls.filter(([query]) => Predicate.isString(query) && query.includes('COUNT(CASE')).length
    },
    db,
    env,
    externalFetch,
    async load(request = new Request(page('/')), database = db) {
      const result = await runTestEffect(
        loadRequestScope(
          new URL(request.url),
          {},
          { request, env: testEnvironment(database, env.DEV_USER_EMAIL, env) },
        ),
      )
      return result
    },
    prepare,
    sqlite,
  }
}

const cleanupScopeLoader = function cleanupScopeLoader({ closeDatabase, restoreFetch }: ScopeLoaderTestContext): void {
  try {
    restoreFetch?.()
  } finally {
    closeDatabase?.()
  }
}

describe('browser catalog loading', () => {
  beforeEach<ScopeLoaderTestContext>(setupScopeLoader)
  afterEach<ScopeLoaderTestContext>(cleanupScopeLoader)

  test<ScopeLoaderTestContext>('verifies browser auth then reads only granted projects directly, without inherited workspace header', async ({
    scopeFixture: { catalogReads, externalFetch, load },
  }) => {
    const scope = await load(
      new Request(page('/issues?projectId=project-a'), { headers: { 'x-workspace-slug': 'unrelated' } }),
    )
    expect(scope).toMatchObject({
      selection: { kind: 'project', project: { id: 'project-a' } },
      projects: [{ id: 'project-a' }],
      auth: { kind: 'human', method: 'dev' },
      workspaces: session.workspaces,
    })
    expect(externalFetch).not.toHaveBeenCalled()
    expect(catalogReads()).toBe(1)
  })

  test<ScopeLoaderTestContext>('retries archived DB catalog exactly once and leaves ordinary catalog active-only', async ({
    scopeFixture: { catalogReads, load, prepare, sqlite },
  }) => {
    sqlite.exec("UPDATE projects SET archived_at = 42 WHERE id = 'project-a'")
    const result = await load()
    expect(result.projects).toStrictEqual([])
    prepare.mockClear()
    const scope = await load(new Request(page('/issues?projectId=project-a')))
    expect(scope.selection).toMatchObject({ kind: 'project', project: { archived_at: 42, id: 'project-a' } })
    expect(catalogReads()).toBe(2)
  })

  test<ScopeLoaderTestContext>('omits unstored project metadata from both catalog and selected scope', async ({
    scopeFixture: { load, sqlite },
  }) => {
    sqlite.exec("UPDATE projects SET slug = NULL WHERE id = 'project-a'")
    const scope = await load(new Request(page('/issues?projectId=project-a')))
    const { slug: _slug, ...summary } = project
    const actual = { ...summary, open_issue_count: 0, backlog_issue_count: 0 }
    expect(scope.projects).toStrictEqual([actual])
    expect(scope.selection).toStrictEqual({ kind: 'project', project: actual, workspace: session.workspaces[0] })
  })
})

describe('browser authentication rejection', () => {
  beforeEach<ScopeLoaderTestContext>(setupScopeLoader)
  afterEach<ScopeLoaderTestContext>(cleanupScopeLoader)

  test<ScopeLoaderTestContext>('rejects Authorization Bearer workspace-restricted before auth or DB even with Access credentials', async ({
    scopeFixture,
  }) => {
    expect.hasAssertions()
    await verifyPreAuthRejection(scopeFixture, 'Bearer workspace-restricted')
  })

  test<ScopeLoaderTestContext>('rejects Authorization Bearer read-restricted before auth or DB even with Access credentials', async ({
    scopeFixture,
  }) => {
    expect.hasAssertions()
    await verifyPreAuthRejection(scopeFixture, 'Bearer read-restricted')
  })

  test<ScopeLoaderTestContext>('rejects Authorization Basic other before auth or DB even with Access credentials', async ({
    scopeFixture,
  }) => {
    expect.hasAssertions()
    await verifyPreAuthRejection(scopeFixture, 'Basic other')
  })

  test<ScopeLoaderTestContext>('rejects Authorization  before auth or DB even with Access credentials', async ({
    scopeFixture,
  }) => {
    expect.hasAssertions()
    await verifyPreAuthRejection(scopeFixture, '')
  })

  test<ScopeLoaderTestContext>('fails closed on invalid Access credentials without falling back to development', async ({
    scopeFixture: { externalFetch, load, prepare },
  }) => {
    const operation = load(new Request(page('/'), { headers: { cookie: 'CF_Authorization=invalid-token' } }))
    await expect(operation).rejects.toHaveProperty('_tag', 'ApiError')
    await expect(operation).rejects.toMatchObject({ message: 'Invalid Access token', status: 401 })
    expect(prepare).not.toHaveBeenCalled()
    expect(externalFetch).not.toHaveBeenCalled()
  })

  test<ScopeLoaderTestContext>('rejects anonymous public-viewer identity before private catalog retrieval', async ({
    scopeFixture: { catalogReads, env, load },
  }) => {
    env.DEV_USER_EMAIL = 'public-viewer@projektor.local'
    const operation = load()
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 403 })
    expect(catalogReads()).toBe(0)
  })
})

describe('browser grant visibility', () => {
  beforeEach<ScopeLoaderTestContext>(setupScopeLoader)
  afterEach<ScopeLoaderTestContext>(cleanupScopeLoader)

  test<ScopeLoaderTestContext>('uses actual membership roles and refreshes grant visibility each request', async ({
    scopeFixture: { load, sqlite },
  }) => {
    const result = await load()
    expect(result.projects.map((item) => item.id)).toStrictEqual(['project-a'])
    sqlite.exec(
      "DELETE FROM group_project_grants; UPDATE workspace_members SET role='admin' WHERE workspace_id='workspace-b'",
    )
    const updated = await load()
    expect(updated.projects.map((item) => item.id)).toStrictEqual(['project-b'])
    expect(updated.workspaces.find((workspace) => workspace.id === 'workspace-b')?.role).toBe('admin')
    const operation = load(new Request(page('/issues?projectId=project-hidden')))
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 404 })
  })

  test<ScopeLoaderTestContext>('retains current DB membership as an additional boundary even with valid identity', async ({
    scopeFixture: { load, sqlite },
  }) => {
    sqlite.exec('DELETE FROM workspace_members')
    const resolvedValue = await load()
    expect(resolvedValue.projects).toStrictEqual([])
  })

  test<ScopeLoaderTestContext>('applies the web app grant predicate to shared workspace-scoped list queries', async ({
    scopeFixture: { db, load, sqlite },
  }) => {
    const scope = await load()
    const rows = await runTestEffect(
      listProjects(db, 'workspace-a', {
        visibility: visibleProjectPredicate(scope, 'workspace-a', schema.projects.id),
      }),
    )
    expect(rows.map((row) => row.id)).toStrictEqual(['project-a'])
    sqlite.exec('DELETE FROM user_group_members')
    const hiddenProjects = runTestEffect(
      listProjects(db, 'workspace-a', {
        visibility: visibleProjectPredicate(scope, 'workspace-a', schema.projects.id),
      }),
    )
    await expect(hiddenProjects).resolves.toStrictEqual([])
  })
})

describe('browser database and decoding failures', () => {
  beforeEach<ScopeLoaderTestContext>(setupScopeLoader)
  afterEach<ScopeLoaderTestContext>(cleanupScopeLoader)

  test<ScopeLoaderTestContext>('fails closed on missing or incomplete DB bindings', async ({
    scopeFixture: { load },
  }) => {
    // oxlint-disable-next-line unicorn/no-null -- Exercise the public request failure when the D1 binding is missing.
    const missingDatabase = load(new Request(page('/')), null as unknown as D1Database)
    await expect(missingDatabase).rejects.toHaveProperty('_tag', 'ApiError')
    await expect(missingDatabase).rejects.toMatchObject({ kind: 'request', status: 500 })
    const incompleteDatabase = load(new Request(page('/')), {} as D1Database)
    await expect(incompleteDatabase).rejects.toHaveProperty('_tag', 'ApiError')
    await expect(incompleteDatabase).rejects.toMatchObject({ kind: 'request', status: 500 })
  })

  test<ScopeLoaderTestContext>('redacts SQL failures without API catalog fallback', async ({
    scopeFixture: { load, prepare },
  }) => {
    prepare.mockImplementationOnce(() => {
      // oxlint-disable-next-line rules/require-tagged-error -- SQLite driver failures are ordinary native Error values; this verifies credentials remain redacted.
      throw new Error('secret SQL credential')
    })
    const [result] = await Promise.allSettled([load()])
    assert(result.status === 'rejected', 'Expected the SQL failure to reject the request')
    const failure: unknown = result.reason
    expect(failure).toHaveProperty('_tag', 'ApiError')
    expect(failure).toMatchObject({ message: 'An unexpected error occurred.', status: 500 })
    expect(JSON.stringify(failure)).not.toContain('secret SQL credential')
  })

  test('rejects weak/malformed membership and project payloads instead of casting them', () => {
    expect(() => decodeAuthSession({ user: session.user, workspaces: [{ slug: 'alpha', role: 'owner' }] })).toThrow(
      '["workspaces"][0]["id"]',
    )
    // oxlint-disable-next-line unicorn/no-null -- The schema must reject an explicit null for its required workspace slug.
    expect(() => decodeProjectCatalog([{ ...project, workspace_slug: null }])).toThrow('[0]["workspace_slug"]')
  })
})
