import { Array, Predicate, String } from 'effect'

import { hasSingleItem } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { agentSessionHeartbeatCutoff, currentEpochSeconds } from '#contracts/time.ts'

import { assertIssueAccess, isWorkspaceAdmin } from './access.ts'
import { ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import findAgentSessionOwnershipQuery from './sql/find-agent-session-ownership.sql'
import listActiveSessionsByCredentialQuery from './sql/list-active-sessions-by-credential.sql'
import listLiveSessionsByCredentialQuery from './sql/list-live-sessions-by-credential.sql'
import touchLiveAgentHeartbeatQuery from './sql/touch-live-agent-heartbeat.sql'
import type { ServiceCtx } from './types.ts'

export const agentSessionCredential = function agentSessionCredential(ctx: ServiceCtx): string | undefined {
  if (isNonEmptyText(ctx.auth?.credentialId)) {
    return ctx.auth.credentialId
  }
  if (ctx.auth?.kind === 'human' && (ctx.auth.method === 'access' || ctx.auth.method === 'dev')) {
    return `user:${ctx.userId}`
  }
  return undefined
}

export const assertAgentSessionAccess = async function assertAgentSessionAccess(
  ctx: ServiceCtx,
  id: string,
  options?: { allowAdministrativeOverride?: boolean },
): Promise<void> {
  const session = await findAgentSessionOwnershipQuery.run(ctx.db, { id, workspaceId: ctx.workspaceId })
  if (!session) {
    throw new NotFoundError('Agent session not found')
  }
  if (!(options?.allowAdministrativeOverride === true && isWorkspaceAdmin(ctx.role))) {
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

export const touchAgentHeartbeatIfLive = async function touchAgentHeartbeatIfLive(
  ctx: ServiceCtx,
  id: string,
): Promise<void> {
  const cutoff = agentSessionHeartbeatCutoff()
  await touchLiveAgentHeartbeatQuery.run(ctx.db, {
    agentId: id,
    cutoff,
    now: currentEpochSeconds(),
    workspaceId: ctx.workspaceId,
  })
}

export const resolveAgentSessionId = async function resolveAgentSessionId(
  ctx: ServiceCtx,
  provided: string | undefined,
  opts: { idField: 'id' | 'agentId'; includeStale?: boolean; allowAdministrativeOverride?: boolean },
): Promise<string> {
  if (Predicate.isNotNullish(provided) && String.isNonEmpty(provided)) {
    await assertAgentSessionAccess(ctx, provided, opts)
    return provided
  }

  const credentialId = agentSessionCredential(ctx)
  if (Predicate.isNullish(credentialId) || String.isEmpty(credentialId)) {
    throw new ValidationError(
      validationIssues([], {
        [opts.idField]: [`No session on this credential. Pass ${opts.idField} from register_agent`],
      }),
    )
  }

  const cutoff = agentSessionHeartbeatCutoff()
  const live = await listLiveSessionsByCredentialQuery.run(ctx.db, {
    credentialId,
    cutoff,
    tokenId: credentialId,
    workspaceId: ctx.workspaceId,
  })
  const rows =
    Array.isArrayEmpty(live) && opts.includeStale === true
      ? await listActiveSessionsByCredentialQuery.run(ctx.db, {
          credentialId,
          tokenId: credentialId,
          workspaceId: ctx.workspaceId,
        })
      : live

  if (hasSingleItem(rows) && Predicate.isNotNullish(rows[0].id)) {
    await assertAgentSessionAccess(ctx, rows[0].id, opts)
    return rows[0].id
  }

  throw new ValidationError(
    validationIssues([], {
      [opts.idField]: [
        Array.isArrayEmpty(rows)
          ? `No live session on this credential. Pass ${opts.idField} from register_agent`
          : `Several ${opts.includeStale === true ? 'active' : 'live'} sessions on this credential. Pass ${opts.idField} from register_agent`,
      ],
    }),
  )
}
