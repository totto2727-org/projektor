import { Schema } from 'effect'
import { beforeAll, beforeEach, describe, expect, test } from 'vite-plus/test'

import { seedIssue } from '#api/test/helpers.ts'
import { ItemsResponse } from '#api/test/response-json.ts'
import { runIndexedInOrder } from '#tests/run-effect.ts'

import { raiseResponseRateLimit, seedResponseContext, tool } from './response-shaping-scenario-fixture.ts'
import type { ResponseShapingTestContext } from './response-shaping-scenario-fixture.ts'

const TruncatedPage = Schema.Struct({ ...ItemsResponse.fields, truncated: Schema.optional(Schema.Boolean) })

describe('covers PROJ-891: MCP tools', () => {
  beforeAll(raiseResponseRateLimit)
  beforeEach<ResponseShapingTestContext>(seedResponseContext)

  test<ResponseShapingTestContext>('list_comments is never cut: every comment is returned', async ({ fixture }) => {
    const issue = await seedIssue(fixture.workspaceId, fixture.projectId, fixture.userId, { title: 'Chatty' })
    await runIndexedInOrder(30, async (index): Promise<void> => {
      await tool(
        fixture,
        { arguments: { body: `${index} ${'c'.repeat(1000)}`, issueId: issue.id }, name: 'add_comment' },
        Schema.Unknown,
      )
    })
    const res = await tool(
      fixture,
      {
        arguments: {
          issueId: issue.id,
        },
        name: 'list_comments',
      },
      TruncatedPage,
    )
    expect(res.items).toHaveLength(30)
    expect(res.truncated).toBeUndefined()
  })
})
