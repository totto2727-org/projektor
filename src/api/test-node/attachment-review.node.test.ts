import { describe, expect, test } from '@effect/vitest'

import { filesTools } from '#api/mcp/files.ts'

describe('attachment review MCP inputs', () => {
  test('advertises mutually exclusive set/clear input shapes to MCP clients', () => {
    const tool = filesTools.find(({ name }) => name === 'set_attachment_review_status')

    expect(tool?.inputSchema).toMatchObject({
      required: ['issueId', 'attachmentId', 'action'],
      properties: {
        action: {
          anyOf: [
            { properties: { kind: { enum: ['set'] } }, required: ['kind', 'status'] },
            { properties: { kind: { enum: ['clear'] } }, required: ['kind'] },
          ],
        },
      },
    })
  })
})
