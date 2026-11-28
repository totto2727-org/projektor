import { currentEpochSeconds } from '#contracts/time.ts'
import { definePlugin, defineMCPTool } from '#plugin-sdk'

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
      inputSchema: {
        type: 'object',
        required: ['issueId', 'prUrl', 'prNumber', 'repo'],
        properties: {
          issueId: { type: 'string' },
          prUrl: { type: 'string' },
          prNumber: { type: 'number' },
          repo: { type: 'string' },
        },
      },
      async handler(input, ctx) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- MCP dispatch validates inputSchema; direct plugin calls remain unchecked and flow to the database.
        const { issueId, prUrl, prNumber, repo } = input as {
          issueId: string
          prUrl: string
          prNumber: number
          repo: string
        }
        // oxlint-disable-next-line rules/no-raw-crypto -- The persisted link ID is a fresh UUID in the plugin database.
        const id = crypto.randomUUID()
        await ctx.db
          .prepare(
            'INSERT INTO github_links (id, issue_id, pr_url, pr_number, repo, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .bind(id, issueId, prUrl, prNumber, repo, currentEpochSeconds())
          .run()
        return { id }
      },
    }),
  ],
})
