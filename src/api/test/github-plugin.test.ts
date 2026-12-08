import { assert, describe, expect, test } from '@effect/vitest'

import { githubPlugin } from '#plugins/github/plugin.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'

describe('example GitHub plugin', () => {
  test('validates its input before storing a link', async () => {
    const migration = githubPlugin.migrations?.at(0)
    const tool = githubPlugin.mcpTools?.at(0)
    assert(migration)
    assert(tool)
    await env.DB.prepare(migration.sql).run()
    const issueId = await runTestEffect(fixtureUuid)
    const ctx = { db: env.DB, kv: env.KV, r2: env.R2, workspaceId: 'example-workspace', userId: 'example-user' }
    const input = { issueId, prUrl: 'https://example.com/demo/repo/pull/42', prNumber: 42, repo: 'demo/repo' }

    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      required: ['issueId', 'prUrl', 'prNumber', 'repo'],
      properties: { prNumber: { type: 'number' } },
    })
    await expect(tool.handler({ ...input, prNumber: '42' }, ctx)).rejects.toMatchObject({ kind: 'validation' })

    const reply = await tool.handler({ ...input, ignoredProperty: true }, ctx)
    const { results } = await env.DB.prepare(
      'SELECT id, issue_id AS issueId, pr_url AS prUrl, pr_number AS prNumber, repo FROM github_links WHERE issue_id = ?',
    )
      .bind(issueId)
      .all<{ id: string }>()

    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject(input)
    expect(reply).toStrictEqual({ id: results[0]?.id })
  })
})
