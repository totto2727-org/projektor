import { assert, beforeEach, describe, expect, test } from '@effect/vitest'
import { eq } from 'drizzle-orm'
import { Predicate } from 'effect'
import type { Effect, Schema } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { schema } from '#db'
import * as queries from '#services'
import { searchIssues } from '#services/issue-search.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runIndexedInOrder, runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'
import {
  authHeaders,
  seedComment,
  seedCustomFieldDef,
  seedCustomFieldValue,
  seedIssue,
  seedProjectFixture,
  seedProject,
  seedTaskStatus,
  seedTaskType,
} from './helpers.ts'
import { fetchNativeApi } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

interface IssueQueryFixture {
  fixture: Awaited<ReturnType<typeof seedProjectFixture>>
}

const setupIssueQuery = async function setupIssueQuery(scenario: IssueQueryFixture): Promise<void> {
  scenario.fixture = await seedProjectFixture({ role: 'owner' })
}

const api = async function api<S extends Schema.Constraint>(
  scenario: IssueQueryFixture,
  path: string,
  resultSchema: S,
): Promise<S['Type']> {
  const response = await fetchNativeApi(`http://localhost/api/${path}`, {
    headers: authHeaders(scenario.fixture.token, scenario.fixture.slug),
  })

  expect(response.status).toBe(200)

  return readNativeJson(response, resultSchema)
}

const expectIssueResponse = function expectIssueResponse(
  result: typeof ApiResults.apiGetIssue.Type,
  expected: unknown,
): void {
  const { url, links, ...actual } = result

  expect(url).toSatisfy(Predicate.isString)
  expect(links).toStrictEqual([])
  expect(actual).toStrictEqual(expected)
}
const expectFirstPage = function expectFirstPage(page: Effect.Success<ReturnType<typeof queries.listIssues>>): void {
  const [issue] = page.items

  expect(page.total).toBe(3)
  expect(issue).not.toHaveProperty('body')
  expect(issue.assignee_name).toBe('Test User')

  const { rollup } = issue
  assert.isDefined(rollup)

  expect({ ...rollup, byStatus: Object.keys(rollup.byStatus) }).toStrictEqual({
    byStatus: [],
    done: 0,
    remaining: 0,
    total: 0,
  })
}

describe('shared issue queries over the API D1 pool', () => {
  beforeEach<IssueQueryFixture>(setupIssueQuery)

  test<IssueQueryFixture>('preserves JSON labels and extras while omitting missing joins and assignee_name', async (scenario) => {
    const issue = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId, {
      assigneeId: scenario.fixture.userId,
    })
    const field = await seedCustomFieldDef(scenario.fixture.workspaceId, { key: 'size', type: 'number' })
    await seedCustomFieldValue(issue.id, field.id, '3')
    await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId, {
      parentId: issue.id,
      status: 'done',
    })
    await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId, {
      parentId: issue.id,
      status: 'cancelled',
    })
    const row = await runTestEffect(
      queries.getIssue(env.DB, scenario.fixture.workspaceId, { ref: `PROJ-0${issue.number}` }),
    )

    expect(row).not.toHaveProperty('assignee_name')
    expect(row?.labels).toBe('[]')
    expect(row).not.toHaveProperty('status_name')

    const extras = await runTestEffect(queries.getIssueExtras(env.DB, scenario.fixture.workspaceId, issue.id))

    expect(extras.rollup).toStrictEqual({
      byStatus: { cancelled: 1, done: 1 },
      done: 2,
      remaining: 0,
      total: 2,
    })

    const result = await api(scenario, `issues/${issue.id}`, ApiResults.apiGetIssue)
    expectIssueResponse(result, { ...row, ...extras })
  })

  test<IssueQueryFixture>('keeps cursor tie-breaking, first-page totals, optional body/rollups and assignee metadata', async (scenario) => {
    await runIndexedInOrder(3, async (): Promise<void> => {
      await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId, {
        createdAt: 100,
        assigneeId: scenario.fixture.userId,
      })
    })
    const page = await runTestEffect(
      queries.listIssues(env.DB, scenario.fixture.workspaceId, { limit: 2, includeRollups: true }),
    )
    expectFirstPage(page)
    const { nextCursor } = page
    assert(Predicate.isNotNullish(nextCursor))
    const [createdAt, id] = nextCursor.split(':')
    const next = await runTestEffect(
      queries.listIssues(env.DB, scenario.fixture.workspaceId, {
        limit: 2,
        cursor: { createdAt: Number(createdAt), id },
        includeBody: true,
      }),
    )

    expect(next).not.toHaveProperty('total')
    expect(next.items).toHaveLength(1)
    expect(next.items[0]).toHaveProperty('body', '')
    expect(new Set([...page.items, ...next.items].map((issue) => issue.id)).size).toBe(3)

    const actual = await api(scenario, 'issues?limit=2&includeRollups=1', ApiResults.apiListIssues)

    expect({
      ...actual,
      items: actual.items.map(({ url: _url, ...row }) => row),
    }).toStrictEqual(page)
  })

  test<IssueQueryFixture>('takes app-supplied visibility and applies numeric custom-field filters without owning authorization', async (scenario) => {
    const visible = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId)
    const hiddenProject = await seedProject(scenario.fixture.workspaceId, 'HIDDEN')
    await seedIssue(scenario.fixture.workspaceId, hiddenProject.id, scenario.fixture.userId)
    const field = await seedCustomFieldDef(scenario.fixture.workspaceId, { key: 'size', type: 'number' })
    await seedCustomFieldValue(visible.id, field.id, '10')
    const definition = await runTestEffect(queries.findIssueCustomField(env.DB, scenario.fixture.workspaceId, 'size'))

    expect(definition?.id).toBe(field.id)

    const page = await runTestEffect(
      queries.listIssues(env.DB, scenario.fixture.workspaceId, {
        limit: 30,
        customField: { id: field.id, op: 'gte', value: '5' },
        visibility: eq(schema.issues.projectId, scenario.fixture.projectId),
      }),
    )

    expect(page.items.map((item) => item.id)).toStrictEqual([visible.id])
    await expect(
      runTestEffect(queries.findIssueCustomField(env.DB, scenario.fixture.workspaceId, 'missing')),
    ).resolves.toBeUndefined()
  })
})

describe('batched issue queries', () => {
  beforeEach<IssueQueryFixture>(setupIssueQuery)

  test<IssueQueryFixture>('preserves batch order, padded refs, deduplication and caller identifiers for missing rows', async (scenario) => {
    const first = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId)
    const second = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId)
    const page = await runTestEffect(
      queries.getIssuesBatch(env.DB, scenario.fixture.workspaceId, {
        refs: [`PROJ-0${second.number}`, 'PROJ-999'],
        ids: [first.id, second.id, 'missing'],
      }),
    )

    expect(page.items.map((item) => item.id)).toStrictEqual([second.id, first.id])
    expect(page.missing).toStrictEqual(['PROJ-999', 'missing'])
    expect(page.items[0]).not.toHaveProperty('body')

    const actual = await api(
      scenario,
      `issues/batch?refs=PROJ-0${second.number},PROJ-999&ids=${first.id},${second.id},missing`,
      ApiResults.apiGetIssuesBatch,
    )

    expect({
      ...actual,
      items: actual.items.map(({ url: _url, ...row }) => row),
    }).toStrictEqual(page)
  })

  test<IssueQueryFixture>('decodes joined keys and names when a service batch spans multiple D1 statements', async ({
    fixture,
  }) => {
    const type = await seedTaskType(fixture.workspaceId, { key: 'feature', name: 'Feature' })
    const status = await seedTaskStatus(fixture.workspaceId, { key: 'accepted', name: 'Accepted' })
    const issue = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, {
      typeId: type.id,
      statusId: status.id,
    })
    const CHUNK_SIZE = 90
    const ids = [issue.id, ...Array.from({ length: CHUNK_SIZE }, (_value, index) => `missing-${index}`)]
    const page = await runTestEffect(queries.getIssuesBatch(env.DB, fixture.workspaceId, { ids }))

    expect(page.items).toMatchObject([
      {
        id: issue.id,
        project_key: 'PROJ',
        type_key: 'feature',
        type_name: 'Feature',
        status_key: 'accepted',
        status_name: 'Accepted',
      },
    ])
  })

  test<IssueQueryFixture>('scopes single rows, comments, fields and links to the workspace independently', async (scenario) => {
    const issue = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId)
    await seedComment(issue.id, scenario.fixture.userId, 'Shared comment')
    const other = await seedProjectFixture({ role: 'owner' })

    await expect(runTestEffect(queries.getIssue(env.DB, other.workspaceId, { id: issue.id }))).resolves.toBeUndefined()
    await expect(runTestEffect(queries.listComments(env.DB, other.workspaceId, issue.id))).resolves.toStrictEqual([])
    await expect(
      runTestEffect(queries.listLinksForIssue({ db: env.DB, workspaceId: other.workspaceId }, issue.id)),
    ).resolves.toStrictEqual([])

    const foreignFields = await runTestEffect(queries.batchLoadCustomFields(env.DB, other.workspaceId, [issue.id]))

    expect(Object.keys(foreignFields)).toStrictEqual([])

    const rows = await runTestEffect(queries.listComments(env.DB, scenario.fixture.workspaceId, issue.id))
    const actual = await api(scenario, `issues/${issue.id}/comments`, ApiResults.apiListComments)

    expect(actual).toStrictEqual(rows)
  })
})

describe('issue links and taxonomy', () => {
  beforeEach<IssueQueryFixture>(setupIssueQuery)

  test<IssueQueryFixture>('preserves directional links and taxonomy/definition data conversion', async (scenario) => {
    const source = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId)
    const target = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId)
    await env.DB.prepare(
      'INSERT INTO issue_links (id,workspace_id,source_issue_id,target_issue_id,type,created_by_id,created_at) VALUES (?,?,?,?,?,?,?)',
    )
      .bind(
        await runTestEffect(fixtureUuid),
        scenario.fixture.workspaceId,
        source.id,
        target.id,
        'blocks',
        scenario.fixture.userId,
        1,
      )
      .run()
    const links = await runTestEffect(
      queries.listLinksForIssue({ db: env.DB, workspaceId: scenario.fixture.workspaceId }, target.id),
    )

    expect(links[0]).toMatchObject({
      type: 'blocked_by',
      linkedIssueId: source.id,
      linkedIssueProjectKey: 'PROJ',
    })
    await expect(api(scenario, `issues/${target.id}/links`, ApiResults.apiListLinksForIssue)).resolves.toStrictEqual(
      links,
    )

    await seedTaskStatus(scenario.fixture.workspaceId)
    await seedTaskType(scenario.fixture.workspaceId)
    await seedCustomFieldDef(scenario.fixture.workspaceId, {
      key: 'choice',
      options: ['A', 'B'],
      type: 'select',
    })

    await expect(api(scenario, 'task-statuses', ApiResults.apiListTaskStatuses)).resolves.toStrictEqual(
      await runTestEffect(queries.listTaskStatuses(env.DB, scenario.fixture.workspaceId)),
    )
    await expect(api(scenario, 'task-types', ApiResults.apiListTaskTypes)).resolves.toStrictEqual(
      await runTestEffect(queries.listTaskTypes(env.DB, scenario.fixture.workspaceId)),
    )
    await expect(api(scenario, 'custom-fields', ApiResults.apiListCustomFieldDefs)).resolves.toStrictEqual(
      await runTestEffect(queries.listCustomFieldDefs(env.DB, scenario.fixture.workspaceId)),
    )
  })

  test<IssueQueryFixture>('uses literal FTS sanitization and unchanged search result keys', async (scenario) => {
    const issue = await seedIssue(scenario.fixture.workspaceId, scenario.fixture.projectId, scenario.fixture.userId, {
      title: 'needle issue',
    })
    await env.DB.prepare('INSERT INTO issues_fts(issue_id,workspace_id,title,body) VALUES (?,?,?,?)')
      .bind(issue.id, scenario.fixture.workspaceId, 'needle issue', '')
      .run()
    const rows = await runTestEffect(searchIssues(env.DB, scenario.fixture.workspaceId, { query: 'needle', limit: 20 }))

    expect(rows[0]).toStrictEqual({
      id: issue.id,
      number: issue.number,
      title: 'needle issue',
      status: 'backlog',
      priority: 'none',
      project_id: scenario.fixture.projectId,
      project_key: 'PROJ',
      project_name: 'Test Project',
    })
    await expect(api(scenario, 'issues/search?q=needle', ApiResults.apiSearchIssues)).resolves.toStrictEqual(rows)
    await expect(
      runTestEffect(searchIssues(env.DB, scenario.fixture.workspaceId, { query: '***', limit: 20 })),
    ).resolves.toStrictEqual([])
    await expect(
      runTestEffect(searchIssues(env.DB, scenario.fixture.workspaceId, { query: 'needle OR', limit: 20 })),
    ).resolves.toStrictEqual([])
  })
})
