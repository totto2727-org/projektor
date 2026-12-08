import { Effect, Schema } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { definePlugin, defineMCPTool } from '#plugin-sdk'

const GitHubLinkInput = Schema.Struct({
  issueId: Schema.String,
  prUrl: Schema.String,
  prNumber: Schema.Finite,
  repo: Schema.String,
})
const isGitHubLinkInput = Schema.is(GitHubLinkInput)
const { schema: inputSchema } = Schema.toJsonSchemaDocument(GitHubLinkInput)

export const githubPlugin = definePlugin({
  id: 'github',
  name: 'GitHub',
  version: '0.1.0',
  migrations: [
    {
      version: 1,
      sql: `CREATE TABLE IF NOT EXISTS github_links (
        id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL,
        pr_url TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        repo TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`,
    },
  ],
  mcpTools: [
    defineMCPTool({
      name: 'github_link_pr',
      description: 'Link a GitHub pull request to an issue',
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      inputSchema,
      handler: (input, ctx) =>
        Effect.gen(function* () {
          if (!isGitHubLinkInput(input)) {
            return yield* Effect.fail(new ValidationError(validationIssues(['Invalid pull request link'])))
          }
          const { issueId, prUrl, prNumber, repo } = input
          const id = SecureRandom.uuidV4Unsafe()
          yield* Effect.tryPromise({
            try: async () =>
              ctx.db
                .prepare(
                  'INSERT INTO github_links (id, issue_id, pr_url, pr_number, repo, created_at) VALUES (?, ?, ?, ?, ?, ?)',
                )
                .bind(id, issueId, prUrl, prNumber, repo, currentEpochSeconds())
                .run(),
            catch: (error) => error,
          })
          return { id }
        }),
    }),
  ],
})
