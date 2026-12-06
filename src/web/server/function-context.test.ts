import { assert, afterEach, describe, expect, test, vi } from '@effect/vitest'
import { Iterable, Cause, Data, Effect, Exit } from 'effect'

import type { AuthSession, ProjectSummary } from '#core/web/scope.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { createTestDatabase } from '@/test/database.ts'

import { resolveFunctionContext } from './function-context.ts'
import type { FunctionOptions, FunctionSelector } from './function-context.ts'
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
  name: 'Project A',
  key: 'ALPHA',
  slug: 'alpha-project',
  workspace_id: 'workspace-a',
  workspace_name: 'Alpha',
  workspace_slug: 'alpha',
  open_issue_count: 0,
  backlog_issue_count: 0,
  created_at: 1,
  updated_at: 2,
}

const databases: ReturnType<typeof createTestDatabase>[] = []

class ProgrammerDefect extends Data.TaggedError('ProgrammerDefect') {}

const cleanupDatabases = function cleanupDatabases(): void {
  resetAuthCachesForTests()
  Iterable.forEach(databases.splice(0), (database) => {
    database.close()
  })
}

interface FunctionContextFixture {
  run: <A, E>(operation: Effect.Effect<A, E, RequestServices>) => Promise<A>
  env: ReturnType<typeof testEnvironment>
  database: ReturnType<typeof createTestDatabase>
  invalidated: ReturnType<typeof vi.fn<() => void>>
}

const fixture = function fixture(
  path = '/issues',
  auth: AuthSession = session,
  catalog: Readonly<ProjectSummary[]> = [project],
): FunctionContextFixture {
  resetAuthCachesForTests()
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite
    .prepare('INSERT INTO users(id,email,name,created_at) VALUES(?,?,?,1)')
    .run(auth.user.id, auth.user.email, auth.user.name)
  Iterable.forEach(session.workspaces, (workspace) => {
    database.sqlite
      .prepare('INSERT INTO workspaces(id,name,slug,created_at) VALUES(?,?,?,1)')
      .run(workspace.id, workspace.name, workspace.slug)
  })
  Iterable.forEach(auth.workspaces, (workspace) => {
    database.sqlite
      .prepare('INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,?,1)')
      .run(workspace.id, auth.user.id, workspace.role)
  })
  Iterable.forEach(catalog, (item) => {
    database.sqlite
      .prepare(
        'INSERT INTO projects(id,workspace_id,name,key,slug,description,created_at,updated_at,archived_at) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        item.id,
        item.workspace_id,
        item.name,
        item.key,
        // oxlint-disable-next-line unicorn/no-null -- SQLite requires SQL NULL for an absent bound project slug.
        item.slug ?? null,
        // oxlint-disable-next-line unicorn/no-null -- SQLite requires SQL NULL for an absent bound description.
        item.description ?? null,
        item.created_at,
        item.updated_at,
        // oxlint-disable-next-line unicorn/no-null -- SQLite requires SQL NULL for an absent bound archive timestamp.
        item.archived_at ?? null,
      )
    database.sqlite
      .prepare('INSERT INTO user_groups(id,workspace_id,name,created_at) VALUES(?,?,?,1)')
      .run(`group-${item.id}`, item.workspace_id, `Group ${item.id}`)
    database.sqlite
      .prepare('INSERT INTO user_group_members(group_id,user_id,added_by,added_at) VALUES(?,?,?,1)')
      .run(`group-${item.id}`, auth.user.id, auth.user.id)
    database.sqlite
      .prepare("INSERT INTO group_project_grants(group_id,project_id,role) VALUES(?,?, 'viewer')")
      .run(`group-${item.id}`, item.id)
  })
  const invalidated = vi.fn<() => void>()
  const env = testEnvironment(database.db, auth.user.email)
  const run = async function run<A, E>(operation: Effect.Effect<A, E, RequestServices>): Promise<A> {
    const result = await runTestEffect(
      Effect.gen(function* () {
        const request = new Request(`https://front.example.test${path}`, {
          method: 'POST',
          headers: {
            'x-user-id': 'spoofed',
            'x-workspace-slug': 'untrusted',
            origin: 'https://front.example.test',
          },
        })
        const services = yield* makeRequestServices(request, env)
        const invalidate = services.invalidate.pipe(Effect.tap(() => Effect.sync(invalidated)))
        const requestServices = { ...services, invalidate }
        // oxlint-disable-next-line rules/no-effect-provide -- Observe invalidation on the request services used by the tested operation.
        return yield* operation.pipe(Effect.provideService(RequestServices, requestServices))
      }),
    )
    return result
  }
  return { run, env, database, invalidated }
}

describe('workspace and project selectors', () => {
  afterEach(cleanupDatabases)

  test('resolves a workspace query without a page URL or inferred project', async () => {
    const { run, invalidated } = fixture()
    const context = await run(resolveFunctionContext({ workspaceSlug: 'alpha' }, { requireWorkspace: true }))
    expect(context).toMatchObject({
      workspaceSlug: 'alpha',
      scope: { selection: { kind: 'workspace' }, user: { id: 'user-a' }, auth: { kind: 'human', method: 'dev' } },
    })
    expect(context.projectId).toBeUndefined()
    expect(context).not.toHaveProperty('api')
    expect(invalidated).not.toHaveBeenCalled()
  })

  test('uses an explicit project ID to derive its authenticated workspace', async () => {
    const { run } = fixture()
    const context = await run(
      resolveFunctionContext({ projectId: 'project-a' }, { requireProject: true, requireWorkspace: true }),
    )
    expect(context.workspaceSlug).toBe('alpha')
    expect(context.projectId).toBe('project-a')
  })

  test('does not inherit workspace/project hints from the invoking page', async () => {
    const { run } = fixture('/issues?workspace=alpha&projectId=project-a')
    const context = await run(resolveFunctionContext({ workspaceSlug: undefined }))
    expect(context.scope.selection).toStrictEqual({ kind: 'global' })
    expect(context.workspaceSlug).toBeUndefined()
    expect(context.projectId).toBeUndefined()
  })

  test('lets explicit workspace selection replace unrelated page context', async () => {
    const { run } = fixture('/issues?workspace=alpha&projectId=project-a')
    const context = await run(resolveFunctionContext({ workspaceSlug: 'beta' }, { requireWorkspace: true }))
    expect(context.workspaceSlug).toBe('beta')
    expect(context.projectId).toBeUndefined()
  })
})

describe('invalid and unauthorized selectors', () => {
  afterEach(cleanupDatabases)

  test.each([
    [{ requireWorkspace: true }, 'Select a workspace for this operation.'],
    [{ requireProject: true }, 'Select a project for this operation.'],
  ] satisfies Readonly<Readonly<[FunctionOptions, string]>[]>)(
    'rejects missing explicit selectors even with a unique catalog: %o',
    async (options, message) => {
      const { run } = fixture('/issues', {
        ...session,
        workspaces: [session.workspaces[0]],
      })
      const operation = run(resolveFunctionContext({ workspaceSlug: undefined }, options))
      await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
      await expect(operation).rejects.toMatchObject({ message, status: 400 })
    },
  )

  test.each([{ workspaceSlug: '' }, { projectId: '' }] satisfies Readonly<FunctionSelector[]>)(
    'rejects malformed semantic selection: %o',
    async (selector) => {
      const { run, database } = fixture()
      database.sqlite.exec('DROP TABLE users')
      const operation = run(resolveFunctionContext(selector))
      await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
      await expect(operation).rejects.toMatchObject({ status: 400 })
    },
  )

  test('rejects a workspace outside current membership', async () => {
    const { run } = fixture()
    const operation = run(resolveFunctionContext({ workspaceSlug: 'missing' }))
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 403 })
  })

  test('rejects contradictory workspace/project selection', async () => {
    const { run } = fixture()
    const operation = run(resolveFunctionContext({ workspaceSlug: 'beta', projectId: 'project-a' }))
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 404 })
  })

  test('requires actual project IDs, not a matching key or slug alias', async () => {
    const { run } = fixture()
    const operation = run(resolveFunctionContext({ projectId: 'ALPHA' }))
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 404 })
  })

  test('rejects catalog entities whose membership has been revoked', async () => {
    const { run } = fixture('/issues', { ...session, workspaces: [] })
    const operation = run(resolveFunctionContext({ projectId: 'project-a' }))
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 404 })
  })
})

describe('serverfn failure propagation', () => {
  afterEach(cleanupDatabases)

  test('preserves typed authentication failures and never invalidates during resolution', async () => {
    const { run, env, invalidated } = fixture()
    env.ENVIRONMENT = 'production'
    const operation = run(resolveFunctionContext({ workspaceSlug: undefined }))
    await expect(operation).rejects.toHaveProperty('_tag', 'ApiError')
    await expect(operation).rejects.toMatchObject({ status: 401 })
    expect(invalidated).not.toHaveBeenCalled()
  })

  test('does not catch defects or transform interruption into a result abstraction', async () => {
    const { run } = fixture()
    const failure = new ProgrammerDefect()
    const defect = await run(
      Effect.gen(function* () {
        const services = yield* RequestServices
        return yield* resolveFunctionContext({ workspaceSlug: undefined }).pipe(
          // oxlint-disable-next-line rules/no-effect-provide -- Inject a defective scope to verify the function context preserves defects.
          Effect.provideService(RequestServices, { ...services, scope: () => Effect.die(failure) }),
          Effect.exit,
        )
      }),
    )
    assert(Exit.isFailure(defect), 'Expected a failed exit')
    expect(Cause.hasDies(defect.cause)).toBe(true)
    const interrupted = await run(
      Effect.gen(function* () {
        const services = yield* RequestServices
        return yield* resolveFunctionContext({ workspaceSlug: undefined }).pipe(
          // oxlint-disable-next-line rules/no-effect-provide -- Inject an interrupted scope to verify the function context preserves cancellation.
          Effect.provideService(RequestServices, { ...services, scope: () => Effect.interrupt }),
          Effect.exit,
        )
      }),
    )
    assert(Exit.isFailure(interrupted), 'Expected a failed exit')
    expect(Cause.hasInterrupts(interrupted.cause)).toBe(true)
  })
})
