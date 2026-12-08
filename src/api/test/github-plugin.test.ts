import { assert, expect, layer } from '@effect/vitest'
import { Effect } from 'effect'

import { githubPlugin } from '#plugins/github/plugin.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { testPlatformLayer } from '#tests/run-effect.ts'

import { env } from './fixture-api.ts'

layer(testPlatformLayer)('example GitHub plugin', (it) => {
  it.effect('validates its input before storing a link', () =>
    Effect.gen(function* () {
      const migration = githubPlugin.migrations?.at(0)
      const tool = githubPlugin.mcpTools?.at(0)
      assert(migration)
      assert(tool)
      yield* Effect.promise(async () => env.DB.prepare(migration.sql).run())
      const issueId = yield* fixtureUuid
      const ctx = { db: env.DB, kv: env.KV, r2: env.R2, workspaceId: 'example-workspace', userId: 'example-user' }
      const input = { issueId, prUrl: 'https://example.com/demo/repo/pull/42', prNumber: 42, repo: 'demo/repo' }

      expect(tool.inputSchema).toMatchObject({
        type: 'object',
        required: ['issueId', 'prUrl', 'prNumber', 'repo'],
        properties: { prNumber: { type: 'number' } },
      })
      expect(yield* Effect.flip(tool.handler({ ...input, prNumber: '42' }, ctx))).toMatchObject({ kind: 'validation' })

      const reply = yield* tool.handler({ ...input, ignoredProperty: true }, ctx)
      const { results } = yield* Effect.promise(async () =>
        env.DB.prepare(
          'SELECT id, issue_id AS issueId, pr_url AS prUrl, pr_number AS prNumber, repo FROM github_links WHERE issue_id = ?',
        )
          .bind(issueId)
          .all<{ id: string }>(),
      )

      expect(results).toHaveLength(1)
      expect(results[0]).toMatchObject(input)
      expect(reply).toStrictEqual({ id: results[0]?.id })
    }),
  )
})
