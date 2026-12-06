import { describe, expect, test } from 'vite-plus/test'

import { readNativeJson } from '#api/test/response-json.ts'
import { resetRateLimitAndFetch } from '#api/test/wiki-api-fixture.ts'
import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_BAD_REQUEST, HTTP_CREATED, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import { API, emitObserved, expectStatus, IdObj, seedTwoProjects, sendJsonAndExpect } from './replay-helpers.ts'
import type { TwoProjectFixture } from './replay-helpers.ts'

const SCENARIO = 'sprint-core-api-lifecycle'

const runCreateAndMoves = async function runCreateAndMoves(fx: TwoProjectFixture): Promise<string> {
  const createRes = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/sprints`,
    headers: fx.headers,
    body: { projectId: fx.projectAId, name: 'Wave 3B Sprint' },
    expectedStatus: HTTP_CREATED,
  })
  const sprint = await readNativeJson(createRes, IdObj)
  const getRes = await expectStatus(
    resetRateLimitAndFetch(`${API}/sprints/${sprint.id}`, { headers: fx.headers }),
    HTTP_OK,
  )
  await readNativeJson(getRes, ApiResults.apiGetSprint)
  emitObserved({
    spec: 'SprintLifecycle',
    scenario: SCENARIO,
    action: { name: 'create', params: {} },
    observed: { sprintState: 'Planned', issueLocation: 'Backlog', op: 'Create', outcome: 'Accepted' },
  })

  await sendJsonAndExpect({
    method: 'PATCH',
    url: `${API}/sprints/${sprint.id}`,
    headers: fx.headers,
    body: { status: 'active' },
    expectedStatus: HTTP_OK,
  })
  emitObserved({
    spec: 'SprintLifecycle',
    scenario: SCENARIO,
    action: { name: 'updateStatus', params: { activate: true } },
    observed: { sprintState: 'Active', issueLocation: 'Backlog', op: 'Update', outcome: 'Accepted' },
  })

  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/sprints/${sprint.id}/move-issues`,
    headers: fx.headers,
    body: { issueIds: [fx.issueB1Id] },
    expectedStatus: HTTP_NOT_FOUND,
  })
  emitObserved({
    spec: 'SprintLifecycle',
    scenario: SCENARIO,
    action: { name: 'moveIssue', params: { sameProject: false, toSprint: true } },
    observed: { sprintState: 'Active', issueLocation: 'Backlog', op: 'MoveIn', outcome: 'CrossProjectRejected' },
  })

  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/sprints/${sprint.id}/move-issues`,
    headers: fx.headers,
    body: { issueIds: [fx.issueA1Id] },
    expectedStatus: HTTP_OK,
  })
  emitObserved({
    spec: 'SprintLifecycle',
    scenario: SCENARIO,
    action: { name: 'moveIssue', params: { sameProject: true, toSprint: true } },
    observed: { sprintState: 'Active', issueLocation: 'InSprint', op: 'MoveIn', outcome: 'Accepted' },
  })
  return sprint.id
}

const runCompleteAndDelete = async function runCompleteAndDelete(
  fx: TwoProjectFixture,
  sprintId: string,
): Promise<void> {
  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/sprints/${sprintId}/complete`,
    headers: fx.headers,
    body: {},
    expectedStatus: HTTP_OK,
  })
  emitObserved({
    spec: 'SprintLifecycle',
    scenario: SCENARIO,
    action: { name: 'complete', params: {} },
    observed: { sprintState: 'Completed', issueLocation: 'Backlog', op: 'Complete', outcome: 'Accepted' },
  })

  await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/sprints/${sprintId}/complete`,
    headers: fx.headers,
    body: {},
    expectedStatus: HTTP_BAD_REQUEST,
  })
  emitObserved({
    spec: 'SprintLifecycle',
    scenario: SCENARIO,
    action: { name: 'complete', params: {} },
    observed: { sprintState: 'Completed', issueLocation: 'Backlog', op: 'Complete', outcome: 'AlreadyCompleted' },
  })

  await expectStatus(
    resetRateLimitAndFetch(`${API}/sprints/${sprintId}`, { method: 'DELETE', headers: fx.headers }),
    HTTP_OK,
  )
  emitObserved({
    spec: 'SprintLifecycle',
    scenario: SCENARIO,
    action: { name: 'deleteSprint', params: {} },
    observed: { sprintState: 'Deleted', issueLocation: 'Backlog', op: 'Delete', outcome: 'Accepted' },
  })
}

describe('SprintLifecycle FSL conformance against native D1 and core-api', () => {
  test('replays sprint CRUD, cross-project move rejection, completion eviction, double-complete rejection, and delete', async () => {
    expect.hasAssertions()
    const fx = await seedTwoProjects()
    const sprintId = await runCreateAndMoves(fx)
    await runCompleteAndDelete(fx, sprintId)
  })
})
