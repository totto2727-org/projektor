import { describe, expect, test } from '@effect/vitest'

import { filesTools } from '#api/mcp/files.ts'

describe('attachment review MCP inputs', () => {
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
