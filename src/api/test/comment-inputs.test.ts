import { describe, expect, test } from '@effect/vitest'

import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'

import { env } from './fixture-api.ts'
import { authHeaders, seedComment, seedIssue, seedIssueFixture, toolError } from './helpers.ts'
import { fetchNativeApi, fetchNativeMcpTool } from './native-fetch.ts'
import {
  IdResponse,
  parseNativeMcpText,
  readNativeJson,
  readNativeMcpResultText,
  RpcTextResponse,
} from './response-json.ts'

const commentRows = async (issueId: string, otherId: string): Promise<{ id: string; body: string }[]> => {
  const { results } = await env.DB.prepare('SELECT id, body FROM issue_comments WHERE issue_id IN (?, ?) ORDER BY id')
    .bind(issueId, otherId)
    .all<{ id: string; body: string }>()
  return results
}

describe('comment target and text contracts', () => {
  test.each(['POST', 'PATCH'] as const)(
    '%s rejects a body target and leaves both writable issues untouched',
    async (method) => {
      const { issueId, projectId, userId, workspaceId, token, slug } = await seedIssueFixture()
      const other = await seedIssue(workspaceId, projectId, userId)
      const first = await seedComment(issueId, userId, 'First')
      const second = await seedComment(other.id, userId, 'Second')
      const collection = `http://localhost/api/issues/${issueId}/comments`
      const url = { POST: collection, PATCH: `${collection}/${first.id}` }[method]
      const before = await commentRows(issueId, other.id)
      const targets = [{ issueId: other.id }, { commentId: second.id }, { issueId: other.id, commentId: second.id }]
      const responses = await Promise.all(
        targets.map(async (target) =>
          fetchNativeApi(url, {
            method,
            headers: authHeaders(token, slug),
            body: JSON.stringify({ body: 'Changed', ...target }),
          }),
        ),
      )

      expect(responses.map((response) => response.status)).toStrictEqual([400, 400, 400])
      await expect(responses[0].json()).resolves.toHaveProperty('error.fieldErrors.issueId')
      await expect(responses[1].json()).resolves.toHaveProperty('error.fieldErrors.commentId')
      await expect(commentRows(issueId, other.id)).resolves.toStrictEqual(before)
    },
  )

  test('stores 10000 supplementary code points through MCP and refuses the next on update', async () => {
    const { issueId, workspaceId, token, slug } = await seedIssueFixture()
    const headers = authHeaders(token, slug)
    const body = '😀'.repeat(MAX_ISSUE_COMMENT_LENGTH)
    const add = await fetchNativeMcpTool(workspaceId, { name: 'add_comment', arguments: { issueId, body } }, headers)
    const added = await readNativeJson(add, RpcTextResponse)
    const { id: commentId } = parseNativeMcpText(readNativeMcpResultText(added.result), IdResponse)
    const update = await fetchNativeMcpTool(
      workspaceId,
      {
        name: 'update_comment',
        arguments: { issueId, commentId, body: `${body}界` },
      },
      headers,
    )

    expect(toolError(await update.json())?.code).toBe('validation')

    const row = await env.DB.prepare('SELECT body FROM issue_comments WHERE issue_id = ? AND id = ?')
      .bind(issueId, commentId)
      .first<{ body: string }>()

    expect(row?.body).toBe(body)
  })
})
