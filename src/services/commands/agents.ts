import { Array, Effect, Predicate, Schema, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import {
  AgentSessionIdSchema,
  FinishWorkSchema,
  ListActiveAgentsSchema,
  RegisterAgentSchema,
  StartWorkSchema,
} from '#contracts/inputs/agents.ts'
import { decodeEffectWith, decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { agentSessionHeartbeatCutoff, currentEpochSeconds } from '#contracts/time.ts'
import { d1Commands, runDynamicD1All, sqlNullable } from '#db/reylo.ts'
import type { SqlPredicate } from '#db/reylo.ts'

import { assertIssueAccess, visibleProjectPredicate } from './access.ts'
import { agentSessionCredential, assertAgentSessionAccess, resolveAgentSessionId } from './agent-identity.ts'
import { postMessage } from './agent-messages.ts'
import { NotFoundError } from './errors.ts'
import { claimFiles, releaseClaimsForAgent } from './file-claims.ts'
import { claimIssue, releaseLeasesForAgent } from './issue-leases.ts'
import { updateIssue } from './issues.ts'
import { resolveVisibleProject } from './projects.ts'
import endAgentSessionQuery from './sql/end-agent-session.sql'
import findActiveAgentSessionIdQuery from './sql/find-active-agent-session-id.sql'
import findAgentSessionByIdQuery from './sql/find-agent-session-by-id.sql'
import findAgentSessionIdQuery from './sql/find-agent-session-id.sql'
import insertAgentSessionQuery from './sql/insert-agent-session.sql'
import touchAgentSessionHeartbeatQuery from './sql/touch-agent-session-heartbeat.sql'
import type { ServiceCtx } from './types.ts'

const coordinationUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

interface AgentSessionRow {
  id: string | null
  workspaceId: string
  issueId: string | null
  tokenId: string | null
  name: string
  status: string
  startedAt: number
  lastHeartbeatAt: number
  endedAt: number | null
}
type AgentSession = Omit<AgentSessionRow, 'id' | 'issueId' | 'tokenId' | 'status' | 'endedAt'> & {
  id: string
  issueId?: string
  tokenId?: string
  status: 'active' | 'ended'
  endedAt?: number
}
type ActiveAgent = AgentSession & { issueRef?: string; live: boolean }

const readAgentSession = ({ id, issueId, tokenId, status, endedAt, ...session }: AgentSessionRow): AgentSession => ({
  ...session,
  id: id ?? '',
  status: status === 'ended' ? 'ended' : 'active',
  ...(Predicate.isNotNullish(issueId) && { issueId }),
  ...(Predicate.isNotNullish(tokenId) && { tokenId }),
  ...(Predicate.isNotNullish(endedAt) && { endedAt }),
})

interface StartedWork {
  claimedFiles: Effect.Success<ReturnType<typeof claimFiles>>['created']
  lease: Effect.Success<ReturnType<typeof claimIssue>>
  sessionId: string
}

const isApiTokenMethod = function isApiTokenMethod(method: string): boolean {
  return method === 'pk' || method === 'pat'
}

const decodeRegisterAgent = Schema.decodeUnknownResult(RegisterAgentSchema, { onExcessProperty: 'error' })
const decodeAgentSessionId = Schema.decodeUnknownResult(AgentSessionIdSchema, { onExcessProperty: 'error' })
const decodeStartWork = Schema.decodeUnknownResult(StartWorkSchema, { onExcessProperty: 'error' })
const decodeFinishWork = Schema.decodeUnknownResult(FinishWorkSchema, { onExcessProperty: 'error' })
const decodeListActiveAgents = Schema.decodeUnknownResult(ListActiveAgentsSchema)

export const registerAgent = Effect.fn('registerAgent')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentSession, unknown, SecureRandom.SecureRandom> {
  const { issueId, name } = yield* decodeStrictEffectWith(decodeRegisterAgent, raw)

  if (isNonEmptyText(issueId)) {
    yield* Effect.tryPromise({
      catch: identity,
      try: async () => assertIssueAccess(ctx, issueId, 'edit'),
    })
  }

  const id = yield* coordinationUuid
  const now = currentEpochSeconds()
  const tokenId =
    isNonEmptyText(ctx.auth?.credentialId) && isApiTokenMethod(ctx.auth.method) ? ctx.auth.credentialId : undefined

  const row = yield* d1Commands(ctx.db).run(insertAgentSessionQuery, {
    authMethod: sqlNullable(ctx.auth?.method),
    credentialId: sqlNullable(agentSessionCredential(ctx)),
    id,
    issueId: sqlNullable(issueId),
    lastHeartbeatAt: now,
    name,
    startedAt: now,
    tokenId: sqlNullable(tokenId),
    workspaceId: ctx.workspaceId,
  })
  return readAgentSession(row)
}, Effect.uninterruptible)

export const endAgent = Effect.fn('endAgent')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentSession, unknown> {
  const data = yield* decodeStrictEffectWith(decodeAgentSessionId, raw)
  const id = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      resolveAgentSessionId(ctx, data.id, {
        idField: 'id',
        includeStale: true,
        allowAdministrativeOverride: true,
      }),
  })

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findAgentSessionIdQuery, { id, workspaceId: ctx.workspaceId })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }

  yield* commands.run(endAgentSessionQuery, {
    endedAt: currentEpochSeconds(),
    id,
    workspaceId: ctx.workspaceId,
  })

  yield* Effect.promise(async () => releaseClaimsForAgent(ctx, id))
  yield* Effect.promise(async () => releaseLeasesForAgent(ctx, id))

  const row = yield* commands.run(findAgentSessionByIdQuery, { id })
  if (!row) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }
  return readAgentSession(row)
}, Effect.uninterruptible)

export const startWork = Effect.fn('startWork')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<StartedWork, unknown, SecureRandom.SecureRandom> {
  const { issue: issueId, paths, name } = yield* decodeStrictEffectWith(decodeStartWork, raw)

  const session = yield* registerAgent(ctx, { name, issueId })

  return yield* Effect.gen(function* () {
    const lease = yield* claimIssue(ctx, { issueId, agentId: session.id })

    const { created: claimedFiles } =
      paths && Array.isReadonlyArrayNonEmpty(paths)
        ? yield* claimFiles(ctx, { issueId, agentId: session.id, paths })
        : { created: [] }

    yield* postMessage(ctx, {
      scope: `issue:${issueId}`,
      agentId: session.id,
      body: `${name} started work`,
    })

    return fieldsInOrder([
      ['sessionId', session.id],
      ['lease', lease],
      ['claimedFiles', claimedFiles],
    ])
  }).pipe(
    Effect.onError(() =>
      endAgent(ctx, { id: session.id }).pipe(
        Effect.tapCause((compensationCause) =>
          Effect.sync(() => {
            hostDiagnostics.error('startWork: compensating endAgent failed', compensationCause)
          }),
        ),
        Effect.ignore,
      ),
    ),
  )
}, Effect.uninterruptible)

export const heartbeatAgent = Effect.fn('heartbeatAgent')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentSession, unknown> {
  const data = yield* decodeStrictEffectWith(decodeAgentSessionId, raw)
  const id = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolveAgentSessionId(ctx, data.id, { idField: 'id', includeStale: true }),
  })

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findActiveAgentSessionIdQuery, { id, workspaceId: ctx.workspaceId })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }

  yield* commands.run(touchAgentSessionHeartbeatQuery, {
    id,
    now: currentEpochSeconds(),
    workspaceId: ctx.workspaceId,
  })

  const row = yield* commands.run(findAgentSessionByIdQuery, { id })
  if (!row) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }
  return readAgentSession(row)
}, Effect.uninterruptible)

export const finishWork = Effect.fn('finishWork')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentSession, unknown, SecureRandom.SecureRandom> {
  const { sessionId, issue: issueId, completionReport, status } = yield* decodeStrictEffectWith(decodeFinishWork, raw)
  yield* Effect.tryPromise({ catch: identity, try: async () => assertIssueAccess(ctx, issueId, 'edit') })
  yield* Effect.tryPromise({ catch: identity, try: async () => assertAgentSessionAccess(ctx, sessionId) })

  if (Predicate.isNotNullish(status) || Predicate.isNotNullish(completionReport)) {
    yield* updateIssue(ctx, issueId, {
      ...(Predicate.isNotNullish(status) ? { status } : undefined),
      ...(Predicate.isNotNullish(completionReport) ? { completionReport } : undefined),
      agentSessionId: sessionId,
    })
  }

  return yield* endAgent(ctx, { id: sessionId })
}, Effect.uninterruptible)

const buildActiveAgentsQuery = (
  ctx: ServiceCtx,
  {
    cutoff,
    includeStale,
    issueId,
    projectId,
  }: Readonly<{ cutoff: number; includeStale?: boolean; issueId?: string; projectId?: string }>,
): SqlPredicate => {
  const clauses = ['agent_sessions.workspace_id = ?', "agent_sessions.status = 'active'"]
  const params: unknown[] = [ctx.workspaceId]
  if (includeStale !== true) {
    clauses.push('agent_sessions.last_heartbeat_at > ?')
    params.push(cutoff)
  }
  if (isNonEmptyText(issueId)) {
    clauses.push('agent_sessions.issue_id = ?')
    params.push(issueId)
  }
  if (isNonEmptyText(projectId)) {
    clauses.push('issues.project_id = ?')
    params.push(projectId)
  }
  const vis = visibleProjectPredicate(ctx, 'issues.project_id')
  if (vis) {
    clauses.push(`(agent_sessions.issue_id IS NULL OR (${vis.sql}))`)
    params.push(...vis.params)
  }
  return {
    params: [ctx.workspaceId, ...params],
    sql: `SELECT
      agent_sessions.id,
      agent_sessions.workspace_id AS workspaceId,
      agent_sessions.issue_id AS issueId,
      agent_sessions.token_id AS tokenId,
      agent_sessions.name,
      agent_sessions.status,
      agent_sessions.started_at AS startedAt,
      agent_sessions.last_heartbeat_at AS lastHeartbeatAt,
      agent_sessions.ended_at AS endedAt,
      projects.key AS projectKey,
      issues.number AS issueNumber
    FROM agent_sessions
    LEFT JOIN issues ON agent_sessions.issue_id = issues.id AND issues.workspace_id = ?
    LEFT JOIN projects ON issues.project_id = projects.id
    WHERE ${clauses.join(' AND ')}
    ORDER BY agent_sessions.started_at DESC`,
  }
}

export const listActiveAgents = Effect.fn('listActiveAgents')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ items: ActiveAgent[] }, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodeListActiveAgents, raw)
  const { issueId, includeStale } = data
  const projectId = isNonEmptyText(data.projectId) ? yield* resolveVisibleProject(ctx, data.projectId) : undefined

  const cutoff = agentSessionHeartbeatCutoff()
  const rows = yield* runDynamicD1All<AgentSessionRow & { projectKey: string | null; issueNumber: number | null }>(
    ctx.db,
    'listActiveAgents',
    buildActiveAgentsQuery(ctx, { cutoff, includeStale, issueId, projectId }),
  )

  const items = rows.map(({ projectKey, issueNumber, ...session }): ActiveAgent => {
    const agent: ActiveAgent = Object.assign(readAgentSession(session), { live: session.lastHeartbeatAt > cutoff })
    if (isNonEmptyText(projectKey) && Predicate.isNotNullish(issueNumber)) {
      agent.issueRef = `${projectKey}-${issueNumber}`
    }
    return agent
  })

  return { items }
})
