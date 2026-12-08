import { Effect, Function, Predicate, String } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { sha256Hex } from '#contracts/sha256.ts'
import { SECONDS_PER_DAY, currentEpochSeconds } from '#contracts/time.ts'
import type { WorkspaceBrandOverrides } from '#contracts/workspace-brand.ts'
import { randomHexToken } from '#services/random-token.ts'

import { assertProjectAccess, usersWithProjectReadAccess } from './access.ts'
import { NotFoundError } from './errors.ts'
import type { ServiceCtx } from './types.ts'
import { getWorkspaceBrandForShare, getWorkspaceBrandLogoR2Key } from './workspaces.ts'

/**
 * PROJ-792: creating or revoking a public link needs *edit* access to the
 * issue's project (group grant, or workspace owner/admin) — not merely a
 * non-viewer workspace role. No access → 404 (hides existence); read-only → 403.
 *
 * @param {ServiceCtx} ctx Authenticated service scope for the workspace.
 * @param {string} issueId Issue selected for sharing.
 */
const assertIssueShareable = Effect.fn('assertIssueShareable')(function* (
  ctx: ServiceCtx,
  issueId: string,
): Effect.fn.Return<void, unknown> {
  const issue = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      ctx.db
        .prepare('SELECT project_id FROM issues WHERE id = ? AND workspace_id = ?')
        .bind(issueId, ctx.workspaceId)
        .first<{ project_id: string }>(),
  })
  if (!issue) {
    yield* Effect.fail(new NotFoundError('Issue not found'))
    return
  }
  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      assertProjectAccess(ctx, issue.project_id, {
        mode: 'edit',
        notFoundMessage: 'Issue not found',
        projectLoadedFromWorkspaceRow: true,
      }),
  })
})

const SHARE_LINK_LIFETIME_DAYS = 3
const SHARE_TOKEN_BYTES = 16

export const createShareToken = Effect.fn('createShareToken')(function* (
  ctx: ServiceCtx,
  issueId: string,
): Effect.fn.Return<{ token: string; url: string }, unknown> {
  yield* assertIssueShareable(ctx, issueId)

  const now = currentEpochSeconds()

  const token = randomHexToken(SHARE_TOKEN_BYTES)
  const expiresAt = now + SHARE_LINK_LIFETIME_DAYS * SECONDS_PER_DAY

  // Table share_tokens.id stores sha256(token), never the raw token — see PROJ-239
  const id = yield* sha256Hex(token)
  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      ctx.db
        .prepare(
          'INSERT INTO share_tokens (id, issue_id, workspace_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(id, issueId, ctx.workspaceId, ctx.userId, expiresAt, now)
        .run(),
  })

  return { token, url: `/share/${token}` }
})

/**
 * PROJ-794: a share token resolves only while all of these hold, checked on every read
 * (not by deleting tokens when access changes, so group edits, grant revokes and member
 * removals are all covered with no fan-out):
 * - the token hasn't expired;
 * - its issue still exists (issues are hard-deleted, so a deleted one fails the join)
 *   and the issue's project isn't archived (issues have no archive state of their own);
 * - the token's creator can still read the issue's project — still a workspace member,
 *   and a workspace owner/admin or a member whose group holds a grant on it.
 *
 * @param {D1Database} db Database used for the token, issue and access lookups.
 * @param {string} tokenHash Stored hash of the share token.
 * @returns {Effect.Effect<{ issueId: string, workspaceId: string } | undefined, unknown>} The issue and workspace IDs for a valid link, or undefined when access fails.
 */
const resolveLiveShareToken = Effect.fn('resolveLiveShareToken')(function* (
  db: D1Database,
  tokenHash: string,
): Effect.fn.Return<{ issueId: string; workspaceId: string } | undefined, unknown> {
  const now = currentEpochSeconds()
  const row = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      db
        .prepare(
          `SELECT st.issue_id, st.workspace_id, st.created_by, i.project_id
       FROM share_tokens st
       JOIN issues i ON i.id = st.issue_id AND i.workspace_id = st.workspace_id
       JOIN projects p ON p.id = i.project_id AND p.workspace_id = st.workspace_id
       WHERE st.id = ? AND st.expires_at > ?
         AND p.archived_at IS NULL`,
        )
        .bind(tokenHash, now)
        .first<{ issue_id: string; workspace_id: string; created_by: string; project_id: string }>(),
  })
  if (!row) {
    return undefined
  }

  const allowed = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      usersWithProjectReadAccess({ db, workspaceId: row.workspace_id }, row.project_id, [row.created_by]),
  })
  if (!allowed.has(row.created_by)) {
    return undefined
  }
  return { issueId: row.issue_id, workspaceId: row.workspace_id }
})

interface SharedIssueRow {
  title: string
  body: string | null
  priority: string
  status_name: string | null
  status_category: string | null
  project_key: string | null
  project_name: string | null
  assignee_name: string | null
  created_at: number
  expires_at: number
  workspace_id: string
  workspace_slug: string
}

type PublicIssueFields = Pick<SharedIssueRow, 'title' | 'priority' | 'created_at' | 'expires_at'> &
  Partial<Record<'body' | 'status_name' | 'status_category' | 'project_key' | 'project_name' | 'assignee_name', string>>

const publicIssueFields = (row: SharedIssueRow): PublicIssueFields => ({
  title: row.title,
  ...(Predicate.isNotNullish(row.body) ? { body: row.body } : undefined),
  priority: row.priority,
  ...(Predicate.isNotNullish(row.status_name) ? { status_name: row.status_name } : undefined),
  ...(Predicate.isNotNullish(row.status_category) ? { status_category: row.status_category } : undefined),
  ...(Predicate.isNotNullish(row.project_key) ? { project_key: row.project_key } : undefined),
  ...(Predicate.isNotNullish(row.project_name) ? { project_name: row.project_name } : undefined),
  ...(Predicate.isNotNullish(row.assignee_name) ? { assignee_name: row.assignee_name } : undefined),
  created_at: row.created_at,
  expires_at: row.expires_at,
})

export const getSharedIssue = Effect.fn('getSharedIssue')(function* (
  db: D1Database,
  token: string,
): Effect.fn.Return<
  PublicIssueFields & {
    customFields: { key: string; label: string; type: string; value: string }[]
    brand: WorkspaceBrandOverrides
  },
  unknown
> {
  const id = yield* sha256Hex(token)
  const live = yield* resolveLiveShareToken(db, id)
  if (!live) {
    return yield* Effect.fail(new NotFoundError('Share link not found or expired'))
  }

  const row = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      db
        .prepare(
          `SELECT
        i.title, i.body, i.priority, i.created_at,
        ts.name AS status_name, ts.category AS status_category,
        p.key AS project_key, p.name AS project_name,
        u.name AS assignee_name,
        st.expires_at,
        st.workspace_id AS workspace_id,
        w.slug AS workspace_slug
      FROM share_tokens st
      JOIN issues i ON i.id = st.issue_id
      JOIN workspaces w ON w.id = st.workspace_id
      LEFT JOIN task_statuses ts ON ts.id = i.status_id
      LEFT JOIN projects p ON p.id = i.project_id
      LEFT JOIN users u ON u.id = i.assignee_id
      WHERE st.id = ?`,
        )
        .bind(id)
        .first<SharedIssueRow>(),
  })

  if (!row) {
    return yield* Effect.fail(new NotFoundError('Share link not found or expired'))
  }

  const cfRows = yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      db
        .prepare(
          `SELECT cfd.key, cfd.label, cfd.type, cfv.value
       FROM custom_field_values cfv
       JOIN custom_field_definitions cfd ON cfd.id = cfv.field_id
       WHERE cfv.issue_id = ? AND cfd.is_internal = 0`,
        )
        .bind(live.issueId)
        .all<{ key: string; label: string; type: string; value: string }>(),
  })

  const overrides = yield* getWorkspaceBrandForShare(db, row.workspace_id, row.workspace_slug)
  const brand = isNonEmptyText(overrides.logoUrl) ? { ...overrides, logoUrl: `/api/share/${token}/logo` } : overrides

  return {
    ...publicIssueFields(row),
    ...fieldsInOrder([
      ['customFields', cfRows.results],
      ['brand', brand],
    ]),
  }
})

export const getSharedLogo = Effect.fn('getSharedLogo')(function* (
  db: D1Database,
  r2: R2Bucket,
  token: string,
): Effect.fn.Return<R2ObjectBody | undefined, unknown> {
  const live = yield* resolveLiveShareToken(db, yield* sha256Hex(token))
  if (!live) {
    return live
  }

  const r2Key = yield* getWorkspaceBrandLogoR2Key(db, live.workspaceId)
  if (Predicate.isNullish(r2Key) || String.isEmpty(r2Key)) {
    return undefined
  }

  return (yield* Effect.tryPromise({ catch: Function.identity, try: async () => r2.get(r2Key) })) ?? undefined
})

export const revokeShareToken = Effect.fn('revokeShareToken')(function* (
  ctx: ServiceCtx,
  issueId: string,
): Effect.fn.Return<void, unknown> {
  yield* assertIssueShareable(ctx, issueId)

  yield* Effect.tryPromise({
    catch: Function.identity,
    try: async () =>
      ctx.db
        .prepare('DELETE FROM share_tokens WHERE issue_id = ? AND workspace_id = ?')
        .bind(issueId, ctx.workspaceId)
        .run(),
  })
})
