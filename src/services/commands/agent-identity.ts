import { and, desc, eq, gt, isNull, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { String, Predicate, Array } from 'effect'

import { hasSingleItem } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { AGENT_SESSION_HEARTBEAT_TTL_SECONDS, currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { assertIssueAccess, isWorkspaceAdmin } from './access.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import type { ServiceCtx } from './types.ts'

const AMBIGUOUS_SESSION_COUNT = 2

export const agentSessionCredential = function agentSessionCredential(ctx: ServiceCtx): string | undefined {
  if (isNonEmptyText(ctx.auth?.credentialId)) {
    return ctx.auth.credentialId
  }
  if (ctx.auth?.kind === 'human' && (ctx.auth.method === 'access' || ctx.auth.method === 'dev')) {
    return `user:${ctx.userId}`
  }
  return undefined
}

/** A supplied session ID identifies a resource, never authority to impersonate its holder.
 * Legacy sessions without an ownership key are manageable only by workspace administrators.
 * New browser sessions use a namespaced user key, not a fabricated API-token foreign key.
 *
 * @param {ServiceCtx} ctx Authenticated service scope for the workspace.
 * @param {string} id Agent session to authorize.
 * @param {object} [options] Whether internal cleanup can use administrative access.
 */
export const assertAgentSessionAccess = async function assertAgentSessionAccess(
  ctx: ServiceCtx,
  id: string,
  options: { allowAdministrativeOverride?: boolean } = {},
): Promise<void> {
  const session = await drizzle(ctx.db, { schema })
    .select(
      fieldsInOrder([
        ['credentialId', schema.agentSessions.credentialId],
        ['tokenId', schema.agentSessions.tokenId],
        ['issueId', schema.agentSessions.issueId],
      ]),
    )
    .from(schema.agentSessions)
    .where(and(eq(schema.agentSessions.id, id), eq(schema.agentSessions.workspaceId, ctx.workspaceId)))
    .get()
  if (!session) {
    throw new NotFoundError('Agent session not found')
  }
  if (!(options.allowAdministrativeOverride === true && isWorkspaceAdmin(ctx.role))) {
    const credential = agentSessionCredential(ctx)
    if (
      Predicate.isNullish(credential) ||
      String.isEmpty(credential) ||
      credential !== (session.credentialId ?? session.tokenId)
    ) {
      throw new ForbiddenError('Agent session belongs to another credential')
    }
  }
  if (isNonEmptyText(session.issueId)) {
    await assertIssueAccess(ctx, session.issueId, 'edit')
  }
}

/** Refresh an already-live session after the caller has authorized it.
 *
 * The cutoff and write timestamp are separate clock reads; stale or ended sessions are
 * never revived by a message or file-claim operation.
 *
 * @param {ReturnType<typeof drizzle>} orm The caller's workspace ORM.
 * @param {ServiceCtx} ctx Authorized workspace context.
 * @param {string} id Agent session to refresh.
 * @returns {Promise<void>} Completion of the conditional heartbeat update.
 */
export const touchAgentHeartbeatIfLive = async function touchAgentHeartbeatIfLive(
  orm: ReturnType<typeof drizzle>,
  ctx: ServiceCtx,
  id: string,
): Promise<void> {
  const cutoff = currentEpochSeconds() - AGENT_SESSION_HEARTBEAT_TTL_SECONDS
  await orm
    .update(schema.agentSessions)
    .set({ lastHeartbeatAt: currentEpochSeconds() })
    .where(
      and(
        eq(schema.agentSessions.id, id),
        eq(schema.agentSessions.workspaceId, ctx.workspaceId),
        eq(schema.agentSessions.status, 'active'),
        gt(schema.agentSessions.lastHeartbeatAt, cutoff),
      ),
    )
}

/**
 * PROJ-894: resolve the agent session a call acts as.
 *
 * An explicit `agentId` selects an owned session, even for administrators.
 * Only internal cleanup callers may explicitly enable administrative override.
 * Without one, the credential the call authenticated
 * with (ctx.auth.credentialId, recorded on the session by register_agent) is looked up:
 * exactly one matching session means "that one". Zero or several is a validation error
 * telling the caller to pass agentId. Nothing is held per connection — the answer is
 * derived from the session table on every call, so this stays stateless (PROJ-452).
 *
 * Fleets that share one `pk_` token will normally have several live sessions on it, so
 * for them this always errors and they keep passing agentId — by design.
 *
 * `includeStale`: heartbeat_agent/end_agent may fall back to a session that has just gone
 * stale (that call is what revives it), but only when the credential has no live session;
 * the claim path requires a live one, since a dead session can't hold a lease.
 *
 * @param {ServiceCtx} ctx Authenticated service scope for the workspace.
 * @param {string | undefined} provided Explicit session ID when supplied by the caller.
 * @param {object} [opts] Options for stale fallback and internal administrative access.
 * @returns {Promise<string>} The authorized explicit session ID or the unique matching session ID.
 */
export const resolveAgentSessionId = async function resolveAgentSessionId(
  ctx: ServiceCtx,
  provided: string | undefined,
  opts: { includeStale?: boolean; allowAdministrativeOverride?: boolean } = {},
): Promise<string> {
  if (Predicate.isNotNullish(provided) && String.isNonEmpty(provided)) {
    await assertAgentSessionAccess(ctx, provided, opts)
    return provided
  }

  const credentialId = agentSessionCredential(ctx)
  if (Predicate.isNullish(credentialId) || String.isEmpty(credentialId)) {
    throw new ValidationError(
      validationIssues([], {
        agentId: ['no session on this credential — pass agentId from register_agent'],
      }),
    )
  }

  const orm = drizzle(ctx.db, { schema })
  const base = [
    eq(schema.agentSessions.workspaceId, ctx.workspaceId),
    or(
      eq(schema.agentSessions.credentialId, credentialId),
      and(isNull(schema.agentSessions.credentialId), eq(schema.agentSessions.tokenId, credentialId)),
    ),
    eq(schema.agentSessions.status, 'active'),
  ]
  // Two rows are enough to tell "exactly one" from "several".
  const find = (extra: SQL[]): PromiseLike<{ id: string }[]> =>
    orm
      .select({ id: schema.agentSessions.id })
      .from(schema.agentSessions)
      .where(and(...base, ...extra))
      .orderBy(desc(schema.agentSessions.lastHeartbeatAt))
      .limit(AMBIGUOUS_SESSION_COUNT)

  const cutoff = currentEpochSeconds() - AGENT_SESSION_HEARTBEAT_TTL_SECONDS
  const live = await find([gt(schema.agentSessions.lastHeartbeatAt, cutoff)])
  /* Heartbeat and end must be able to reach a session that has just gone stale (that call
   * revives it) — but only when no live session exists, so an abandoned session left
   * behind by a crash can't make a lone agent's id-less heartbeat ambiguous. */
  const rows = Array.isArrayEmpty(live) && opts.includeStale === true ? await find([]) : live

  if (hasSingleItem(rows)) {
    await assertAgentSessionAccess(ctx, rows[0].id, opts)
    return rows[0].id
  }

  throw new ValidationError(
    validationIssues([], {
      agentId: [
        Array.isArrayEmpty(rows)
          ? 'no live session on this credential — pass agentId from register_agent'
          : `several ${opts.includeStale === true ? 'active' : 'live'} sessions on this credential — pass agentId from register_agent`,
      ],
    }),
  )
}
