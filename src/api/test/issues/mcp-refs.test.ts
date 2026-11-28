import { Schema } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { seedIssue, seedProjectFixture, toolError } from '#api/test/helpers.ts'
import { TitleItemsResponse, parseNativeMcpText, IdResponse, readNativeMcpResultText } from '#api/test/response-json.ts'

import { callMcpTool, seedIssueRefFixture, callIssueFixtureMcpTool } from './scenario-fixture.ts'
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
