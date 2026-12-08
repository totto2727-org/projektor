import { describe, expect, test, assert } from '@effect/vitest'
import { Schema, Effect, Iterable } from 'effect'

import { issuesTools } from '#api/mcp/issues.ts'
import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedIssue, seedProjectFixture, toolError } from '#api/test/helpers.ts'
import { fetchNativeApi } from '#api/test/native-fetch.ts'
import {
  IdResponse,
  readNativeJson,
  TitleItemsResponse,
  parseNativeMcpText,
  readNativeMcpResultText,
  JsonRecordResponse,
  IdListResponse,
} from '#api/test/response-json.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { seedScenarioFixture, callMcpTool, seedIssueRefFixture, callIssueFixtureMcpTool } from './scenario-fixture.ts'
import type { IssueProjectFixture } from './scenario-fixture.ts'

const seedIssueInputValidationFixture = async function seedIssueInputValidationFixture(): Promise<
  IssueProjectFixture & { mcpCall: (params: unknown) => ReturnType<typeof callMcpTool> }
> {
  const { token, slug, workspaceId, userId, projectId }: IssueProjectFixture = await seedProjectFixture({
    role: 'owner',
  })

  const mcpCall = async function mcpCall(params: unknown): ReturnType<typeof callMcpTool> {
    return callMcpTool({ workspaceId, token, slug }, params)
  }
  return { mcpCall, projectId, slug, token, userId, workspaceId }
}

describe('issues API', () => {
  test('auto-increments issue number per project', async () => {
    const { listIssues, projectId, slug, token } = await seedScenarioFixture()
    await runInOrder(['Issue A', 'Issue B', 'Issue C'], async (title): Promise<void> => {
      await fetchNativeApi('http://localhost/api/issues', {
        body: JSON.stringify({ projectId, title }),
        headers: authHeaders(token, slug),
        method: 'POST',
      })
    })
    const { page } = await listIssues()
    const numbers = (page.items as { number: number }[])
      .map((issue) => issue.number)
      .toSorted((left, right) => left - right)

    expect(numbers).toStrictEqual([1, 2, 3])
  })

  test('concurrent creates in the same project receive distinct issue numbers', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const [res1, res2] = await Promise.all([
      fetchNativeApi('http://localhost/api/issues', {
        body: JSON.stringify({ projectId, title: 'Concurrent A' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      }),
      fetchNativeApi('http://localhost/api/issues', {
        body: JSON.stringify({ projectId, title: 'Concurrent B' }),
        headers: authHeaders(token, slug),
        method: 'POST',
      }),
    ])

    expect(res1.status).toBe(201)
    expect(res2.status).toBe(201)

    const { number: n1 } = await readNativeJson(res1, Schema.Struct({ number: Schema.Number }))
    const { number: n2 } = await readNativeJson(res2, Schema.Struct({ number: Schema.Number }))

    expect(n1).not.toBe(n2)
  })

  test('handles PATCH /api/issues/:id updates status', async () => {
    const { projectId, slug, token } = await seedScenarioFixture()
    const createRes = await fetchNativeApi('http://localhost/api/issues', {
      body: JSON.stringify({ projectId, title: 'To update' }),
      headers: authHeaders(token, slug),
      method: 'POST',
    })
    const { id } = await readNativeJson(createRes, IdResponse)

    const patchRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      body: JSON.stringify({ status: 'in_progress' }),
      headers: authHeaders(token, slug),
      method: 'PATCH',
    })

    expect(patchRes.status).toBe(200)

    const getRes = await fetchNativeApi(`http://localhost/api/issues/${id}`, {
      headers: authHeaders(token, slug),
    })
    const issue = await readNativeJson(getRes, Schema.Struct({ status: Schema.String }))

    expect(issue.status).toBe('in_progress')
  })
})

describe('covers PROJ-712 — unrecognized MCP params are rejected, not silently dropped', () => {
  test('list_issues rejects an unknown param instead of ignoring it', async () => {
    const { mcpCall, projectId, userId, workspaceId } = await seedIssueInputValidationFixture()
    await seedIssue(workspaceId, projectId, userId, { title: 'Some issue' })
    const res = await mcpCall({ arguments: { projectKey: projectId }, name: 'list_issues' })

    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')
  })

  test('get_issue rejects an unknown param instead of ignoring it', async () => {
    const { mcpCall, projectId } = await seedIssueInputValidationFixture()
    const createResp = await mcpCall({
      arguments: { projectId, title: 'For get_issue' },
      name: 'create_issue',
    })
    const { id } = parseNativeMcpText(readNativeMcpResultText(createResp.result), IdResponse)

    const res = await mcpCall({ arguments: { bogus: 'x', id }, name: 'get_issue' })

    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')
  })

  test('create_issue_link rejects an unknown param instead of ignoring it', async () => {
    const { mcpCall, projectId } = await seedIssueInputValidationFixture()
    const rpcResponse = await mcpCall({ arguments: { projectId, title: 'A' }, name: 'create_issue' })
    const secondCreation = await mcpCall({ arguments: { projectId, title: 'B' }, name: 'create_issue' })
    const { id: aId } = parseNativeMcpText(readNativeMcpResultText(rpcResponse.result), IdResponse)
    const { id: bId } = parseNativeMcpText(readNativeMcpResultText(secondCreation.result), IdResponse)

    const res = await mcpCall({
      arguments: { extra: 'x', sourceIssueId: aId, targetIssueId: bId, type: 'blocks' },
      name: 'create_issue_link',
    })

    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')
  })
})

describe('covers PROJ-713 — write tools resolve refs/keys server-side', () => {
  test('update_issue accepts a ref in place of id', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey, userId, workspaceId } = issueMcpFixture
    const { number } = await seedIssue(workspaceId, projectId, userId, { title: 'Ref update' })
    const ref = `${projectKey}-${number}`

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id: ref, title: 'Renamed via ref' },
      name: 'update_issue',
    })

    expect(res.error).toBeUndefined()

    const getRes = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { ref }, name: 'get_issue' })
    const issue = parseNativeMcpText(readNativeMcpResultText(getRes.result), Schema.Struct({ title: Schema.String }))

    expect(issue.title).toBe('Renamed via ref')
  })

  test('delete_issue accepts a ref in place of id', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey, userId, workspaceId } = issueMcpFixture
    const { number } = await seedIssue(workspaceId, projectId, userId, { title: 'Ref delete' })
    const ref = `${projectKey}-${number}`

    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id: ref }, name: 'delete_issue' })

    expect(res.error).toBeUndefined()

    const getRes = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { ref }, name: 'get_issue' })

    expect(getRes.error).toBeUndefined()
    expect(toolError(getRes)?.code).toBe('not_found')
  })

  test('create_issue_link accepts refs for sourceIssueId/targetIssueId', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey, userId, workspaceId } = issueMcpFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'B' })

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: {
        sourceIssueId: `${projectKey}-${issue.number}`,
        targetIssueId: `${projectKey}-${currentIssue.number}`,
        type: 'blocks',
      },
      name: 'create_issue_link',
    })

    expect(res.error).toBeUndefined()

    const linksRes = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { issueId: issue.id },
      name: 'list_issue_links',
    })
    const links = parseNativeMcpText(
      readNativeMcpResultText(linksRes.result),
      Schema.Array(Schema.Struct({ linkedIssueId: Schema.String })).pipe(Schema.mutable),
    )

    expect(links.map((link) => link.linkedIssueId)).toStrictEqual([currentIssue.id])
  })
})

describe('covers PROJ-713 — write tools resolve refs/keys server-side (continued)', () => {
  test('create_issue accepts a project key in place of projectId', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey } = issueMcpFixture
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { projectId: projectKey, title: 'Via project key' },
      name: 'create_issue',
    })

    expect(res.error).toBeUndefined()

    const { id } = parseNativeMcpText(readNativeMcpResultText(res.result), IdResponse)

    const getRes = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id, verbose: true },
      name: 'get_issue',
    })
    const issue = parseNativeMcpText(
      readNativeMcpResultText(getRes.result),
      Schema.Struct({ project_id: Schema.String }),
    )

    expect(issue.project_id).toBe(projectId)
  })

  test('list_issues accepts a project key in place of projectId', async () => {
    const issueMcpFixture = await seedIssueRefFixture()
    const { projectId, projectKey, userId, workspaceId } = issueMcpFixture
    await seedIssue(workspaceId, projectId, userId, { title: 'In project' })

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { projectId: projectKey },
      name: 'list_issues',
    })

    expect(res.error).toBeUndefined()

    const page = parseNativeMcpText(readNativeMcpResultText(res.result), TitleItemsResponse)

    expect(page.items.map((item) => item.title)).toContain('In project')
  })
})

describe('covers PROJ-931 — compact MCP responses', () => {
  test('get_issues fetches up to 50 issues in one call by ref and id', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Batch A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Batch B' })
    const row = await env.DB.prepare('SELECT key FROM projects WHERE id = ?').bind(projectId).first<{ key: string }>()
    assert.exists(row)
    const ref = `${row.key}-${issue.number}`

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { ids: [currentIssue.id], refs: [ref] },
      name: 'get_issues',
    })

    expect(res.error).toBeUndefined()

    const data = parseNativeMcpText(readNativeMcpResultText(res.result), TitleItemsResponse)
    const titles = data.items.map((item) => item.title).toSorted()

    expect(titles).toStrictEqual(['Batch A', 'Batch B'])
  })

  test('fields:[...] keeps requested values and omits unset fields', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, { title: 'Optional fields test' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: ['id', 'assignee_id', 'sprint_id', 'links', 'rollup'], id },
      name: 'get_issue',
    })

    expect(res.error).toBeUndefined()

    const issue = parseNativeMcpText(readNativeMcpResultText(res.result), JsonRecordResponse)

    // Requested fields retain their values and unrequested fields stay absent.
    expect(Object.keys(issue).toSorted()).toStrictEqual(['id', 'links', 'rollup'])
    expect(issue).toMatchObject({ id, links: [], rollup: { total: 0 } })
  })

  test('get_issues rejects more than 50 combined ids', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const ids = await runTestEffect(Effect.replicateEffect(fixtureUuid, 51))
    const res = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { ids }, name: 'get_issues' })

    expect(res.error).toBeUndefined()
    expect(toolError(res)?.code).toBe('validation')
  })
})

describe('covers PROJ-931 — compact MCP responses (continued)', () => {
  test('get_issues preserves request order and reports unresolved/invisible refs+ids as missing', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const issue = await seedIssue(workspaceId, projectId, userId, { title: 'Order A' })
    const currentIssue = await seedIssue(workspaceId, projectId, userId, { title: 'Order B' })
    const row = await env.DB.prepare('SELECT key FROM projects WHERE id = ?').bind(projectId).first<{ key: string }>()
    assert.exists(row)
    const refA = `${row.key}-${issue.number}`
    const missingRef = `${row.key}-999999`
    const missingId = await runTestEffect(fixtureUuid)

    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { ids: [missingId, currentIssue.id], refs: [missingRef, refA] },
      name: 'get_issues',
    })

    expect(res.error).toBeUndefined()

    const data = parseNativeMcpText(
      readNativeMcpResultText(res.result),
      Schema.Struct({
        items: IdListResponse,
        missing: Schema.Array(Schema.String).pipe(Schema.mutable),
      }),
    )

    expect(data.items.map((item) => item.id)).toStrictEqual([issue.id, currentIssue.id])
    expect(data.missing).toStrictEqual([missingRef, missingId])
  })

  test("every compacting tool's description states the omission contract", async () => {
    expect.hasAssertions()

    await seedProjectFixture({
      role: 'owner',
    })
    Iterable.forEach(['get_issue', 'list_issues', 'get_issues'], (name) => {
      const tool = issuesTools.find((candidate) => candidate.name === name)

      expect(tool?.description).toContain(
        'Missing values are omitted. Pass verbose:true to include present empty/default/internal fields.',
      )
    })
  })
})
