import { Schema } from 'effect'
import { expect } from 'vite-plus/test'

import { authHeaders, seedIssue, seedProject, seedWorkspaceRoles } from '#api/test/helpers.ts'
import { requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { resetRateLimitAndFetch } from '#api/test/wiki-api-fixture.ts'

export const API = 'http://localhost/api'
export const ZERO = 0
export const ONE = 1

export interface ObservedStep {
  spec: 'SprintLifecycle' | 'PlanningArtifacts'
  scenario: string
  action: { name: string; params: Record<string, unknown> }
  observed: Record<string, unknown>
}

export const emitObserved = function emitObserved(step: ObservedStep): void {
  // oxlint-disable-next-line no-console -- structured conformance log consumed by oracle.py
  console.log(`PLANNING_LINKS_OBSERVED ${JSON.stringify(step)}`)
}

export interface TwoProjectFixture {
  workspaceId: string
  slug: string
  token: string
  headers: Record<string, string>
  projectAId: string
  projectBId: string
  issueA1Id: string
  issueA2Id: string
  issueB1Id: string
  foreignIssueId: string
}

export const seedTwoProjects = async function seedTwoProjects(): Promise<TwoProjectFixture> {
  const { workspace, owner } = await seedWorkspaceRoles()
  const foreign = await seedWorkspaceRoles()
  const foreignProject = await seedProject(foreign.workspace.id)
  const foreignIssue = await seedIssue(foreign.workspace.id, foreignProject.id, foreign.owner.user.id, {
    title: 'Foreign Issue',
  })
  const projectA = await seedProject(workspace.id)
  const projectB = await seedProject(workspace.id)
  const issueA1 = await seedIssue(workspace.id, projectA.id, owner.user.id, { title: 'Project A Issue 1' })
  const issueA2 = await seedIssue(workspace.id, projectA.id, owner.user.id, { title: 'Project A Issue 2' })
  const issueB1 = await seedIssue(workspace.id, projectB.id, owner.user.id, { title: 'Project B Issue 1' })
  return {
    workspaceId: workspace.id,
    slug: workspace.slug,
    token: owner.token,
    headers: authHeaders(owner.token, workspace.slug),
    projectAId: projectA.id,
    projectBId: projectB.id,
    issueA1Id: issueA1.id,
    issueA2Id: issueA2.id,
    issueB1Id: issueB1.id,
    foreignIssueId: foreignIssue.id,
  }
}

export interface JsonRequestSpec {
  method: 'POST' | 'PATCH' | 'PUT'
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
  expectedStatus: number
}

export const sendJsonAndExpect = async function sendJsonAndExpect(spec: JsonRequestSpec): Promise<Response> {
  const opts = requestOptionsWithBody(spec.method, spec.headers, JSON.stringify(spec.body))
  const res = await resetRateLimitAndFetch(spec.url, opts)
  expect(res.status).toBe(spec.expectedStatus)
  return res
}

export const expectStatus = async function expectStatus(
  pending: Promise<Response>,
  expected: number,
): Promise<Response> {
  const res = await pending
  expect(res.status).toBe(expected)
  return res
}

export const IdObj = Schema.Struct({ id: Schema.String })
export const CreatedSourceObj = Schema.Struct({ id: Schema.String, token: Schema.String })
export const ShareTokenObj = Schema.Struct({ token: Schema.String })
