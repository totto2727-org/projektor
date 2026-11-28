import { describe, expect, test } from 'vite-plus/test'

import {
  seedCustomFieldDef,
  seedCustomFieldValue,
  seedIssue,
  seedMember,
  seedProjectFixture,
  seedUser,
} from '#api/test/helpers.ts'
import {
  JsonRecordResponse,
  RecordItemsResponse,
  parseNativeMcpText,
  readNativeMcpResultText,
} from '#api/test/response-json.ts'

import { callIssueFixtureMcpTool } from './scenario-fixture.ts'

describe('covers PROJ-931 — compact MCP responses', () => {
  test('get_issue keeps non-empty links/customFields/rollup/assignee/parent/labels', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const assignee = await seedUser('proj931-assignee@example.com')
    await seedMember(workspaceId, assignee.id)
    const parent = await seedIssue(workspaceId, projectId, userId, { title: 'Parent' })
    const field = await seedCustomFieldDef(workspaceId, { key: 'proj931_cf', type: 'text' })
    const { id: childId } = await seedIssue(workspaceId, projectId, userId, {
      assigneeId: assignee.id,
      parentId: parent.id,
      title: 'Child with everything',
    })
    await seedCustomFieldValue(childId, field.id, 'hello')
    await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id: childId, labels: ['bug'] },
      name: 'update_issue',
    })
    await seedIssue(workspaceId, projectId, userId, { parentId: parent.id, title: 'Grandchild' })

    const parentRes = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { id: parent.id },
      name: 'get_issue',
    })
    const parentIssue = parseNativeMcpText(readNativeMcpResultText(parentRes.result), JsonRecordResponse)
    expect(parentIssue.rollup).toStrictEqual({
      byStatus: { backlog: 2 },
      done: 0,
      remaining: 2,
      total: 2,
    })

    const childRes = await callIssueFixtureMcpTool(issueMcpFixture, { arguments: { id: childId }, name: 'get_issue' })
    const child = parseNativeMcpText(readNativeMcpResultText(childRes.result), JsonRecordResponse)
    expect(child.assignee_id).toBe(assignee.id)
    expect(child.parent_id).toBe(parent.id)
    expect(child.customFields).toStrictEqual([expect.objectContaining({ key: 'proj931_cf', value: 'hello' })])
    expect(child.labels).toStrictEqual(['bug'])
  })

  test('list_issues items are compacted the same way as get_issue', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    await seedIssue(workspaceId, projectId, userId, { title: 'Compact list item' })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { includeRollups: true },
      name: 'list_issues',
    })
    expect(res.error).toBeUndefined()
    const page = parseNativeMcpText(readNativeMcpResultText(res.result), RecordItemsResponse)
    expect(page.items[0]).not.toHaveProperty('rollup')
    expect(page.items[0]).not.toHaveProperty('customFields')
    expect(page.items[0]).not.toHaveProperty('assignee_id')
  })

  test('fields:[...] returns only the named fields', async () => {
    const issueMcpFixture = await seedProjectFixture({
      role: 'owner',
    })
    const { projectId, userId, workspaceId } = issueMcpFixture
    const { id } = await seedIssue(workspaceId, projectId, userId, {
      priority: 'high',
      title: 'Fields test',
    })
    const res = await callIssueFixtureMcpTool(issueMcpFixture, {
      arguments: { fields: ['id', 'title', 'priority'], id },
      name: 'get_issue',
    })
    expect(res.error).toBeUndefined()
    const issue = parseNativeMcpText(readNativeMcpResultText(res.result), JsonRecordResponse)
    expect(Object.keys(issue).toSorted()).toStrictEqual(['id', 'priority', 'title'])
    expect(issue.title).toBe('Fields test')
  })
})
