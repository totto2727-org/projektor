import { Array, Effect, Predicate, String } from 'effect'

import { hasSingleItem } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { agentSessionHeartbeatCutoff, currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands } from '#db/reylo.ts'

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

export const assertAgentSessionAccess = Effect.fn('assertAgentSessionAccess')(function* (
  ctx: ServiceCtx,
  id: string,
  options?: { allowAdministrativeOverride?: boolean },
): Effect.fn.Return<void, ForbiddenError | NotFoundError> {
  const session = yield* d1Commands(ctx.db).run(findAgentSessionOwnershipQuery, { id, workspaceId: ctx.workspaceId })
  if (!session) {
    yield* Effect.fail(new NotFoundError('Agent session not found'))
    return
  }
  if (!(options?.allowAdministrativeOverride === true && isWorkspaceAdmin(ctx.role))) {
    const credential = agentSessionCredential(ctx)
    if (
      Predicate.isNullish(credential) ||
      String.isEmpty(credential) ||
      credential !== (session.credentialId ?? session.tokenId)
    ) {
      yield* Effect.fail(new ForbiddenError('Agent session belongs to another credential'))
      return
    }
  }
  if (isNonEmptyText(session.issueId)) {
    yield* assertIssueAccess(ctx, session.issueId, 'edit')
  }
})

export const touchAgentHeartbeatIfLive = Effect.fn('touchAgentHeartbeatIfLive')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<void> {
  const cutoff = agentSessionHeartbeatCutoff()
  yield* d1Commands(ctx.db).run(touchLiveAgentHeartbeatQuery, {
    agentId: id,
    cutoff,
    now: currentEpochSeconds(),
    workspaceId: ctx.workspaceId,
  })
})

export const resolveAgentSessionId = Effect.fn('resolveAgentSessionId')(function* (
  ctx: ServiceCtx,
  provided: string | undefined,
  opts: { idField: 'id' | 'agentId'; includeStale?: boolean; allowAdministrativeOverride?: boolean },
): Effect.fn.Return<string, ForbiddenError | NotFoundError | ValidationError> {
  if (Predicate.isNotNullish(provided) && String.isNonEmpty(provided)) {
    yield* assertAgentSessionAccess(ctx, provided, opts)
    return provided
  }

  const credentialId = agentSessionCredential(ctx)
  if (Predicate.isNullish(credentialId) || String.isEmpty(credentialId)) {
    return yield* Effect.fail(
      new ValidationError(
        validationIssues([], {
          [opts.idField]: [`No session on this credential. Pass ${opts.idField} from register_agent`],
        }),
      ),
    )
  }

  const cutoff = agentSessionHeartbeatCutoff()
  const commands = d1Commands(ctx.db)
  const live = yield* commands.run(listLiveSessionsByCredentialQuery, {
    credentialId,
    cutoff,
    tokenId: credentialId,
    workspaceId: ctx.workspaceId,
  })
  const rows =
    Array.isArrayEmpty(live) && opts.includeStale === true
      ? yield* commands.run(listActiveSessionsByCredentialQuery, {
          credentialId,
          tokenId: credentialId,
          workspaceId: ctx.workspaceId,
        })
      : live

  if (hasSingleItem(rows) && Predicate.isNotNullish(rows[0].id)) {
    yield* assertAgentSessionAccess(ctx, rows[0].id, opts)
    return rows[0].id
  }

  const reason = Array.isArrayEmpty(rows)
    ? `No live session on this credential. Pass ${opts.idField} from register_agent`
    : `Several ${opts.includeStale === true ? 'active' : 'live'} sessions on this credential. Pass ${opts.idField} from register_agent`
  return yield* Effect.fail(new ValidationError(validationIssues([], { [opts.idField]: [reason] })))
})
