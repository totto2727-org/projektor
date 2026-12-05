import { describe, expect, test } from 'vite-plus/test'

import { readAttachmentReview } from '#api/http/attachment-review.ts'
import { filesTools } from '#api/mcp/files.ts'

const reviewRequest = (body: string): Request =>
  new Request('https://example.test/api/files/file-a/review-status', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body,
  })

describe('attachment review input boundaries', () => {
  test.each([{ kind: 'set', status: 'in_review' }, { kind: 'clear' }] as const)(
    'decodes the explicit $kind action and ignores a body-supplied attachment ID',
    async (action) => {
      const issueId = 'issue-a'
      const request = reviewRequest(JSON.stringify({ issueId, attachmentId: 'override', action }))
      await expect(readAttachmentReview(request)).resolves.toStrictEqual({ issueId, action })
    },
  )

  test.each([
    '{"issueId":"issue-a","status":null}',
    '{"issueId":"issue-a","action":{"kind":"set"}}',
    '{"issueId":"issue-a","action":{"kind":"clear","status":"done"}}',
  ])('rejects an obsolete, incomplete, or ambiguous request: %s', async (body) => {
    await expect(readAttachmentReview(reviewRequest(body))).rejects.toMatchObject({ kind: 'validation' })
  })

  test('advertises mutually exclusive set/clear input shapes to MCP clients', () => {
    const tool = filesTools.find(({ name }) => name === 'set_attachment_review_status')
    expect(tool?.inputSchema).toMatchObject({
      required: ['issueId', 'attachmentId', 'action'],
      properties: {
        action: {
          oneOf: [
            { properties: { kind: { const: 'set' } }, required: ['kind', 'status'], additionalProperties: false },
            { properties: { kind: { const: 'clear' } }, required: ['kind'], additionalProperties: false },
          ],
        },
      },
    })
  })
})
