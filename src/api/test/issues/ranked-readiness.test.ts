import { Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { seedCustomFieldDef, seedCustomFieldValue, seedIssue } from '#api/test/helpers.ts'
import { parseNativeMcpText, TitleListResponse, readNativeMcpResultText } from '#api/test/response-json.ts'

import { seedPrioritizedMcpFixture } from './scenario-fixture.ts'

describe('get_prioritized_issues MCP tool', () => {
  test('scores issues with story points correctly (smaller SP = higher score)', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    const field = await seedCustomFieldDef(workspaceId, {
      key: 'story_points',
      label: 'Story Points',
      type: 'number',
    })
    const small = await seedIssue(workspaceId, projectId, userId, {
      priority: 'none',
      title: 'Small',
    })
    const large = await seedIssue(workspaceId, projectId, userId, {
      priority: 'none',
      title: 'Large',
    })
    await seedCustomFieldValue(small.id, field.id, '1')
    await seedCustomFieldValue(large.id, field.id, '8')

    const body = await callPrioritized({ includeNotReady: true })
    expect(body.error).toBeUndefined()
    const scoredIssue = Schema.Struct({ _score: Schema.Number, title: Schema.String })
    const data = parseNativeMcpText(
      readNativeMcpResultText(body.result),
      Schema.Struct({
        issues: Schema.Array(scoredIssue),
      }),
    )
    const smallRow = data.issues.find((issue) => issue.title === 'Small')
    const largeRow = data.issues.find((issue) => issue.title === 'Large')
    assert.exists(largeRow)
    assert.exists(smallRow)
    const { _score: smallScore } = smallRow
    const { _score: largeScore } = largeRow
    expect(smallScore).toBeGreaterThan(largeScore)
  })

  // ─── PROJ-253: definition-of-ready filtering ──────────────────────────────
  test('drops not-ready issues by default, and surfaces them with includeNotReady', async () => {
    const { callPrioritized, projectId, userId, workspaceId } = await seedPrioritizedMcpFixture()
    const ready = await seedIssue(workspaceId, projectId, userId, { title: 'Ready' })
    await env.DB.prepare('UPDATE issues SET body = ? WHERE id = ?')
      .bind(
        [
          '## Acceptance criteria',
          '- Does the thing',
          '',
          '## Scope',
          '`src/thing.ts`',
          '',
          '## Verification',
          '`pnpm test`',
        ].join('\n'),
        ready.id,
      )
      .run()
    await seedIssue(workspaceId, projectId, userId, { title: 'Not ready' })

    const defaultBody = await callPrioritized()
    const defaultParsed = parseNativeMcpText(
      readNativeMcpResultText(defaultBody.result),
      Schema.Struct({
        droppedNotReady: Schema.Number,
        issues: TitleListResponse,
      }),
    )
    const defaultTitles = defaultParsed.issues.map((issue) => issue.title)
    expect(defaultTitles).toContain('Ready')
    expect(defaultTitles).not.toContain('Not ready')
    // PROJ-291: dropped not-ready issues are surfaced as a count, not silently gone.
    expect(defaultParsed.droppedNotReady).toBeGreaterThanOrEqual(1)

    const groomingIssue = Schema.Struct({
      title: Schema.String,
      needsGrooming: Schema.optional(Schema.Boolean),
      missingCriteria: Schema.optional(Schema.Array(Schema.String)),
    })
    const withNotReady = await callPrioritized({ includeNotReady: true })
    const data = parseNativeMcpText(
      readNativeMcpResultText(withNotReady.result),
      Schema.Struct({
        issues: Schema.Array(groomingIssue),
      }),
    )
    const notReadyRow = data.issues.find((issue) => issue.title === 'Not ready')
    expect(notReadyRow?.missingCriteria).toStrictEqual(expect.arrayContaining(['acceptance criteria', 'scope/files']))
    const readyRow = data.issues.find((issue) => issue.title === 'Ready')
    expect([notReadyRow?.needsGrooming, readyRow?.needsGrooming]).toStrictEqual([true, undefined])
  })
})
