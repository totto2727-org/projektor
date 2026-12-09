import { Effect } from 'effect'

import { commandUuid } from '#commands/command-uuid.ts'
import { seedDefaultCustomFields } from '#commands/custom-fields.ts'
import { seedDefaultTaskStatuses } from '#commands/task-statuses.ts'
import { seedDefaultTaskTypes } from '#commands/task-types.ts'
import { HTTP_FORBIDDEN, HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { coreFailure } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'
import { issueWorkspaceToken } from '#services/workspace-token.ts'
import { buildMcpAddCommand } from '#types'

interface DevelopmentBootstrap {
  workspace: { id: string; name: string; slug: string }
  user: { id: string; email: string; name: string }
  token: string
  mcpUrl: string
  mcpAddCommand: ReturnType<typeof buildMcpAddCommand>
}

const requireDevelopmentBootstrap = function requireDevelopmentBootstrap(
  env: CoreEnvironment,
  provided: string | undefined,
): Effect.Effect<void, ReturnType<typeof coreFailure>> {
  if (env.ENVIRONMENT !== 'development') {
    return Effect.fail(coreFailure(HTTP_FORBIDDEN, 'Not available in production'))
  }
  if (!isNonEmptyText(env.BOOTSTRAP_SECRET)) {
    return Effect.fail(coreFailure(HTTP_FORBIDDEN, 'Not available'))
  }
  if (provided !== env.BOOTSTRAP_SECRET) {
    return Effect.fail(coreFailure(HTTP_FORBIDDEN, 'Forbidden'))
  }
  return Effect.void
}

const developmentConnection = function developmentConnection(
  { workspace, user, token }: Pick<DevelopmentBootstrap, 'workspace' | 'user' | 'token'>,
  requestUrl: string,
): DevelopmentBootstrap {
  const mcpUrl = `${new URL(requestUrl).origin}/mcp/${workspace.id}`
  return {
    workspace,
    user,
    token,
    mcpUrl,
    mcpAddCommand: buildMcpAddCommand({ workspaceSlug: workspace.slug, mcpUrl, token }),
  }
}

/**
 * Development provisioning stays private and rechecks its secret in Core.
 *
 * @param {CoreEnvironment} env The development Core bindings and configured bootstrap secret.
 * @param {string | undefined} provided The bootstrap secret supplied by the caller.
 * @param {string} requestUrl The request URL whose origin is used for the MCP address.
 * @returns {ReturnType<typeof bootstrapDevelopment>} The development workspace and user, a new API token, and MCP connection details.
 */
export const bootstrapDevelopment = Effect.fn('bootstrapDevelopment')(function* (
  env: CoreEnvironment,
  provided: string | undefined,
  requestUrl: string,
) {
  yield* requireDevelopmentBootstrap(env, provided)
  const email = env.DEV_USER_EMAIL ?? 'admin@projektor.dev'
  const now = currentEpochSeconds()
  const userInsert = env.DB.prepare(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET name = excluded.name`).bind(yield* commandUuid, email, email.split('@')[0], now)
  yield* Effect.promise(async () => userInsert.run())
  const user = yield* Effect.promise(async () =>
    env.DB.prepare('SELECT id, email, name FROM users WHERE email = ?')
      .bind(email)
      .first<DevelopmentBootstrap['user']>(),
  )
  const workspaceInsert =
    env.DB.prepare(`INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, 'projektor', 'projektor', ?)
    ON CONFLICT(slug) DO NOTHING`).bind(yield* commandUuid, now)
  yield* Effect.promise(async () => workspaceInsert.run())
  const workspace = yield* Effect.promise(async () =>
    env.DB.prepare('SELECT id, name, slug FROM workspaces WHERE slug = ?')
      .bind('projektor')
      .first<DevelopmentBootstrap['workspace']>(),
  )
  if (!user || !workspace) {
    throw coreFailure(HTTP_INTERNAL_SERVER_ERROR, 'Development bootstrap failed')
  }
  yield* Effect.promise(async () => {
    await env.DB.prepare(`INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
    VALUES (?, ?, 'owner', ?) ON CONFLICT(workspace_id, user_id) DO NOTHING`)
      .bind(workspace.id, user.id, now)
      .run()
  })
  yield* seedDefaultTaskTypes(env.DB, workspace.id)
  yield* seedDefaultTaskStatuses(env.DB, workspace.id)
  yield* seedDefaultCustomFields(env.DB, workspace.id)
  const { token, hash } = yield* issueWorkspaceToken()
  const tokenInsert =
    env.DB.prepare(`INSERT INTO api_tokens (id, workspace_id, user_id, name, token_hash, scopes, created_at)
    VALUES (?, ?, ?, 'bootstrap', ?, '["read","write"]', ?)`).bind(yield* commandUuid, workspace.id, user.id, hash, now)
  yield* Effect.promise(async () => tokenInsert.run())
  return developmentConnection({ workspace, user, token }, requestUrl)
})
