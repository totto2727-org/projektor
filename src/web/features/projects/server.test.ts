import { Iterable, Effect } from 'effect'
import { isValidElement } from 'react'
import type { ComponentProps } from 'react'
import { assert, describe, expect, test, vi } from 'vite-plus/test'

import { resetProvisioningCacheForTests } from '#commands/provisioning.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect, runInOrder } from '#tests/run-effect.ts'
import { featureDatabase } from '@/features/planning/action-test-fixture.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import type { ApiError, ScopeError } from '@/server/errors.ts'
import { testEnvironment } from '@/server/test/resources.ts'

import type * as Actions from './actions.ts'
import type { ProjectLanding } from './project-landing.tsx'
import type { ProjectList } from './project-list.tsx'
import { renderOverview, renderProjects } from './server.tsx'

vi.mock(import('./actions.ts'), () => ({
  createProject: vi.fn<typeof Actions.createProject>(),
  updateDescription: vi.fn<typeof Actions.updateDescription>(),
  archiveProject: vi.fn<typeof Actions.archiveProject>(),
}))

const runWithDatabase = function runWithDatabase<T>(
  database: ReturnType<typeof featureDatabase>,
  url: URL,
  use: (scope: RequestScope) => Effect.Effect<T, ApiError | ScopeError, RequestServices>,
): { result: Promise<T>; transport: ReturnType<typeof vi.spyOn> } {
  resetAuthCachesForTests()
  resetProvisioningCacheForTests()
  const transport = vi.spyOn(globalThis, 'fetch')
  const result = runTestEffect(
    Effect.gen(function* () {
      const services = yield* makeRequestServices(new Request(url), testEnvironment(database.db))
      const scope = yield* services.scope()
      return yield* use(scope).pipe(Effect.provideService(RequestServices, services))
    }),
  )
  return { result, transport }
}

describe('project pages read named shared queries against migrated D1', () => {
  test('uses the request catalog for active projects and directly loads the archived catalog', async () => {
    expect.hasAssertions()
    const database = featureDatabase()
    database.sqlite.exec("UPDATE projects SET archived_at=99 WHERE id='other'")
    await runInOrder(
      [
        { archived: false, search: '', projectIds: ['p1'] },
        { archived: false, search: '?projectId=other&workspace=alpha', projectIds: ['p1'] },
        { archived: true, search: '?includeArchived=true', projectIds: ['other', 'p1'] },
      ],
      async ({ archived, search, projectIds }): Promise<void> => {
        const url = new URL(`https://front.example/projects${search}`)
        const run = runWithDatabase(database, url, (scope) => renderProjects(scope, url))
        const node = await run.result
        assert(isValidElement<ComponentProps<typeof ProjectList>>(node), 'Expected project list')
        expect(node.props.initialProjects.map((project) => project.id)).toStrictEqual(projectIds)
        expect(node.props.showArchived).toBe(archived)
        expect(run.transport).toHaveBeenCalledTimes(0)
      },
    )
  })

  test('restricts the archived catalog to actual membership and group grants', async () => {
    const database = featureDatabase()
    database.sqlite.exec(`UPDATE workspace_members SET role='member' WHERE user_id='u1';
			UPDATE projects SET archived_at=99 WHERE id='p1';
			INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g1','w1','Allowed',1);
			INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1);
			INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','p1','member')`)
    const url = new URL('https://front.example/projects?includeArchived=true')
    const run = runWithDatabase(database, url, (scope) => renderProjects(scope, url))
    const node = await run.result
    assert(isValidElement<ComponentProps<typeof ProjectList>>(node), 'Expected project list')
    expect(node.props.initialProjects.map((project) => project.id)).toStrictEqual(['p1'])
    expect(run.transport).toHaveBeenCalledTimes(0)
  })
})

describe('project overview shared queries', () => {
  test('maps the camelCase project model and canonical recent issue/wiki/flow DTOs without API reads', async () => {
    const database = featureDatabase()
    database.sqlite.exec(`UPDATE projects SET description='From actual D1' WHERE id='p1';
			INSERT INTO issues (id,workspace_id,project_id,number,title,created_by_id,created_at,updated_at) VALUES
			('i1','w1','p1',1,'Old issue','u1',1,1), ('i2','w1','p1',2,'Recent issue','u1',2,20),
			('hidden','w2','foreign',1,'Private issue','u1',99,99);
			INSERT INTO wiki_pages (id,workspace_id,project_id,slug,title,created_by_id,updated_by_id,created_at,updated_at) VALUES
			('page1','w1','p1','old','Old page','u1','u1',1,1), ('page2','w1','p1','recent','Recent page','u1','u1',2,20),
			('private','w2','foreign','private','Private page','u1','u1',99,99)`)
    const url = new URL('https://front.example/projects/view?projectId=p1&workspace=alpha')
    const run = runWithDatabase(database, url, (scope) => renderOverview(scope, url))
    const node = await run.result
    assert(isValidElement<ComponentProps<typeof ProjectLanding>>(node), 'Expected project landing')
    expect(node.props.initialProject).toStrictEqual({
      // oxlint-disable-next-line unicorn/no-null -- An active project exposes a null archive timestamp.
      archivedAt: null,
      createdAt: 1,
      description: 'From actual D1',
      id: 'p1',
      key: 'PROJ',
      name: 'Project',
      slug: 'project',
      updatedAt: 1,
      workspaceId: 'w1',
    })
    expect({
      issues: node.props.initialIssues.map((issue) => issue.id),
      pages: node.props.initialWiki.map((page) => page.id),
    }).toStrictEqual({ issues: ['i2', 'i1'], pages: ['page2', 'page1'] })
    expect(node.props.initialFlow?.throughputOverTime).toHaveLength(6)
    expect(node.props.workspaceSlug).toBe('alpha')
    expect(run.transport).toHaveBeenCalledTimes(0)
  })

  test('includes an old issue edited after more than thirty newer issues and deterministically limits recency', async () => {
    const database = featureDatabase()
    const insert = database.sqlite.prepare(
      "INSERT INTO issues (id,workspace_id,project_id,number,title,created_by_id,created_at,updated_at) VALUES (?,'w1','p1',?,?,'u1',?,?)",
    )
    Iterable.forEach(Iterable.range(0, 40 - 1), (index): void => {
      insert.run(`recent-${index}`, index + 1, `Issue ${index}`, index + 100, index + 100)
    })
    insert.run('old-edited', 41, 'Old edited issue', 1, 1000)
    const url = new URL('https://front.example/projects/view?projectId=p1&workspace=alpha')
    const node = await runWithDatabase(database, url, (scope) => renderOverview(scope, url)).result
    assert(isValidElement<ComponentProps<typeof ProjectLanding>>(node), 'Expected project landing')
    expect(node.props.initialIssues.map((issue) => issue.id)).toStrictEqual([
      'old-edited',
      'recent-39',
      'recent-38',
      'recent-37',
      'recent-36',
    ])
  })

  test('rejects a selection absent from the authorized catalog before overview queries', async () => {
    const database = featureDatabase()
    const url = new URL('https://front.example/projects/view?projectId=p1')
    const operation = runWithDatabase(database, url, (scope) => renderOverview({ ...scope, projects: [] }, url)).result
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 404 })
  })

  test('keeps database errors private instead of synthesizing an HTTP response', async () => {
    const database = featureDatabase()
    const url = new URL('https://front.example/projects/view?projectId=p1')
    const operation = runWithDatabase(database, url, (scope) => {
      database.sqlite.exec('DROP TABLE task_types')
      return renderOverview(scope, url)
    }).result
    await expect(operation).rejects.toHaveProperty('_tag', 'ApiError')
    await expect(operation).rejects.toMatchObject({ message: 'An unexpected error occurred.', status: 500 })
  })
})
