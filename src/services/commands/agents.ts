import { and, desc, eq, gt, isNull, or } from 'drizzle-orm'
import { Array, Effect, Predicate, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import {
  AgentSessionIdSchema,
  FinishWorkSchema,
  ListActiveAgentsSchema,
  RegisterAgentSchema,
  StartWorkSchema,
} from '#contracts/inputs/agents.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { agentSessionHeartbeatCutoff, currentEpochSeconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { assertIssueAccess, visibleProjectPredicate } from './access.ts'
import { agentSessionCredential, assertAgentSessionAccess, resolveAgentSessionId } from './agent-identity.ts'
import { postMessage } from './agent-messages.ts'
import { NotFoundError, ValidationError } from './errors.ts'
import { claimFiles, releaseClaimsForAgent } from './file-claims.ts'
import { claimIssue, releaseLeasesForAgent } from './issue-leases.ts'
import { updateIssue } from './issues.ts'
import { resolveVisibleProject } from './projects.ts'
import type { ServiceCtx } from './types.ts'

const coordinationUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

const AGENT_SESSION_COLUMNS = {
  id: schema.agentSessions.id,
  workspaceId: schema.agentSessions.workspaceId,
  issueId: schema.agentSessions.issueId,
  tokenId: schema.agentSessions.tokenId,
  name: schema.agentSessions.name,
  status: schema.agentSessions.status,
  startedAt: schema.agentSessions.startedAt,
  lastHeartbeatAt: schema.agentSessions.lastHeartbeatAt,
  endedAt: schema.agentSessions.endedAt,
}

type AgentSessionRow = Pick<typeof schema.agentSessions.$inferSelect, keyof typeof AGENT_SESSION_COLUMNS>
type AgentSession = Omit<AgentSessionRow, 'issueId' | 'tokenId' | 'endedAt'> & {
  issueId?: string
  tokenId?: string
  endedAt?: number
}
type ActiveAgent = AgentSession & { issueRef?: string; live: boolean }

const readAgentSession = ({ issueId, tokenId, endedAt, ...session }: AgentSessionRow): AgentSession => ({
  ...session,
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

export const registerAgent = Effect.fn('registerAgent')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentSession, unknown, SecureRandom.SecureRandom> {
  const result = RegisterAgentSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  const { issueId, name } = result.data

  const orm = drizzle(ctx.db, { schema })

  if (isNonEmptyText(issueId)) {
    yield* Effect.promise(async () => assertIssueAccess(ctx, issueId, 'edit'))
  }

  const id = yield* coordinationUuid
  const now = currentEpochSeconds()

  const row = yield* Effect.promise(async () =>
    orm
      .insert(schema.agentSessions)
      .values({
        id,
        workspaceId: ctx.workspaceId,
        issueId,
        /*
         * PROJ-894: the credential is recorded so an omitted agentId can later resolve to
         * this session. token_id keeps its FK meaning (api_tokens.id), so it is only set
         * for pk/pat credentials; an OAuth grant id lives in credential_id alone.
         */
        tokenId:
          isNonEmptyText(ctx.auth?.credentialId) && isApiTokenMethod(ctx.auth.method)
            ? ctx.auth.credentialId
            : undefined,
        authMethod: ctx.auth?.method,
        credentialId: agentSessionCredential(ctx),
        name,
        status: 'active',
        startedAt: now,
        lastHeartbeatAt: now,
      })
      .returning(AGENT_SESSION_COLUMNS)
      .get(),
  )
  return readAgentSession(row)
}, Effect.uninterruptible)

export const endAgent = Effect.fn('endAgent')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentSession, unknown> {
  const result = AgentSessionIdSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  const id = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      resolveAgentSessionId(ctx, result.data.id, {
        idField: 'id',
        includeStale: true,
        allowAdministrativeOverride: true,
      }),
  })

  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({ id: schema.agentSessions.id })
        .from(schema.agentSessions)
        .where(and(eq(schema.agentSessions.id, id), eq(schema.agentSessions.workspaceId, ctx.workspaceId)))
        .get(),
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }

  const now = currentEpochSeconds()
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .update(schema.agentSessions)
        .set({ endedAt: now, status: 'ended' })
        .where(and(eq(schema.agentSessions.id, id), eq(schema.agentSessions.workspaceId, ctx.workspaceId))),
  })

  yield* Effect.tryPromise({ catch: identity, try: async () => releaseClaimsForAgent(ctx, id) })
  yield* Effect.tryPromise({ catch: identity, try: async () => releaseLeasesForAgent(ctx, id) })

  const row = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm.select(AGENT_SESSION_COLUMNS).from(schema.agentSessions).where(eq(schema.agentSessions.id, id)).get(),
  })

  if (!row) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }
  return readAgentSession(row)
}, Effect.uninterruptible)

/**
 * PROJ-929: register_agent + claim_issue + claim_files (if paths given) + post_message
 * in one call, replacing that 4-call sequence with the caller's own conflict handling
 * intact — claimIssue/claimFiles throw the same ConflictError/ValidationError they
 * always have, unchanged.
 *
 * All-or-nothing with compensating cleanup: D1 has no cross-call interactive
 * transaction, so this is a compensating-action sequence rather than a
 * single atomic write. If claim_issue or claim_files fails after the session was
 * registered, the session is ended immediately (which also releases anything it did
 * manage to claim before the failure), so no live, unaccounted-for session/lease/claim
 * is left behind by a failed start_work call in the ordinary case. If the process
 * itself crashes mid-call (so the compensating end_agent never runs), the claims it
 * made are still reclaimable by the next caller once the session's heartbeat goes
 * stale after the shared heartbeat cutoff — see claim_issue/claim_files's stale-holder reclaim.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} raw The issue ID, agent name and optional file paths.
 * @returns {Effect.Effect<StartedWork, unknown>} The created session, issue lease, and newly claimed files.
 */
export const startWork = Effect.fn('startWork')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<StartedWork, unknown, SecureRandom.SecureRandom> {
  const result = StartWorkSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  const { issue: issueId, paths, name } = result.data

  const session = yield* registerAgent(ctx, { name, issueId })

  return yield* Effect.gen(function* () {
    const lease = yield* claimIssue(ctx, { issueId, agentId: session.id })

    const { created: claimedFiles } =
      paths && Array.isArrayNonEmpty(paths)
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
        Effect.tapError((compensationError) =>
          Effect.sync(() => {
            hostDiagnostics.error('startWork: compensating endAgent failed', compensationError)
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
  const result = AgentSessionIdSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  /*
   * PROJ-894: heartbeat resolves against still-active sessions (not only live ones) —
   * this call is what revives a session that just went stale.
   */
  const id = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolveAgentSessionId(ctx, result.data.id, { idField: 'id', includeStale: true }),
  })

  const orm = drizzle(ctx.db, { schema })
  const existing = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({ id: schema.agentSessions.id })
        .from(schema.agentSessions)
        .where(
          and(
            eq(schema.agentSessions.id, id),
            eq(schema.agentSessions.workspaceId, ctx.workspaceId),
            eq(schema.agentSessions.status, 'active'),
          ),
        )
        .get(),
  })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }

  const now = currentEpochSeconds()
  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .update(schema.agentSessions)
        .set({ lastHeartbeatAt: now })
        .where(and(eq(schema.agentSessions.id, id), eq(schema.agentSessions.workspaceId, ctx.workspaceId))),
  })

  const row = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm.select(AGENT_SESSION_COLUMNS).from(schema.agentSessions).where(eq(schema.agentSessions.id, id)).get(),
  })

  if (!row) {
    return yield* Effect.fail(new NotFoundError('Agent session not found'))
  }
  return readAgentSession(row)
}, Effect.uninterruptible)

/**
 * PROJ-929: optionally transitions the issue via the existing updateIssue path (so
 * completion-report/review-gate rules apply exactly as they do for a plain
 * update_issue call), then ends the session — which already releases every claim and
 * lease it holds (see endAgent). Replaces release_issue + release_files + end_agent
 * (+ an update_issue call, if the issue is being closed) with one call.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} raw The session and issue IDs, optional status and completion report.
 * @returns {ReturnType<typeof endAgent>} The ended session after the issue update, if requested.
 */
export const finishWork = Effect.fn('finishWork')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentSession, unknown, SecureRandom.SecureRandom> {
  const result = FinishWorkSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { sessionId, issue: issueId, completionReport, status } = result.data
  yield* Effect.promise(async () => assertIssueAccess(ctx, issueId, 'edit'))
  yield* Effect.promise(async () => assertAgentSessionAccess(ctx, sessionId))

  if (Predicate.isNotNullish(status) || Predicate.isNotNullish(completionReport)) {
    yield* updateIssue(ctx, issueId, {
      ...(Predicate.isNotNullish(status) ? { status } : undefined),
      ...(Predicate.isNotNullish(completionReport) ? { completionReport } : undefined),
      /*
       * Attributes the transition to this session for the PROJ-375 audit flag and
       * the review-gate's completion-report requirement, exactly as a caller passing
       * agentSessionId on a plain update_issue already does.
       */
      agentSessionId: sessionId,
    })
  }

  return yield* endAgent(ctx, { id: sessionId })
}, Effect.uninterruptible)

/**
 * PROJ-932: defaults to live entries only (status='active' AND heartbeat inside the
 * TTL) — this list was already live-only before PROJ-932; what's new is `includeStale`,
 * which surfaces a session that is still `active` but has stopped heartbeating (a
 * crashed agent whose staleness the fleet might want to see). An `ended` session is
 * never returned, with or without `includeStale` — that flag widens the heartbeat
 * check, it doesn't reach into ended sessions. Each item carries a `live` boolean
 * (true when its heartbeat is inside the TTL) and, when linked to an issue, that
 * issue's display ref (issueRef, e.g. "PROJ-857").
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} raw The optional issue and project filters and stale-session policy.
 * @returns {Effect.Effect<{ items: ActiveAgent[] }, unknown>} The visible agent sessions.
 * Visible active sessions with current liveness and issue references.
 */
export const listActiveAgents = Effect.fn('listActiveAgents')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<{ items: ActiveAgent[] }, unknown, SecureRandom.SecureRandom> {
  const result = ListActiveAgentsSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  const { issueId, includeStale } = result.data
  const projectId = isNonEmptyText(result.data.projectId)
    ? yield* resolveVisibleProject(ctx, result.data.projectId)
    : undefined

  const orm = drizzle(ctx.db, { schema })
  const cutoff = agentSessionHeartbeatCutoff()

  /*
   * `status='active'` is unconditional — an ended session is never returned, whether or
   * not includeStale is set. includeStale only lifts the heartbeat-freshness check below.
   */
  const conditions = [eq(schema.agentSessions.workspaceId, ctx.workspaceId), eq(schema.agentSessions.status, 'active')]
  if (includeStale !== true) {
    conditions.push(gt(schema.agentSessions.lastHeartbeatAt, cutoff))
  }

  if (isNonEmptyText(issueId)) {
    conditions.push(eq(schema.agentSessions.issueId, issueId))
  }
  /*
   * PROJ-932: a session with no issue link has no project to check, so it's excluded
   * once a projectId filter is given (see the list_active_agents tool description).
   */
  if (isNonEmptyText(projectId)) {
    conditions.push(eq(schema.issues.projectId, projectId))
  }

  /*
   * PROJ-316: a non-admin member only sees agents working an issue in a project
   * they can access. Agents not tied to any issue carry no project, so they stay
   * workspace-visible. Owner/admin (predicate undefined) see every agent. The LEFT
   * JOIN to issues below lets the predicate take the joined project id column
   * directly instead of a correlated subquery.
   */
  const vis = visibleProjectPredicate(ctx, schema.issues.projectId)
  if (vis) {
    conditions.push(or(isNull(schema.agentSessions.issueId), vis) ?? vis)
  }

  const rows = yield* Effect.promise(async () =>
    orm
      .select({
        ...AGENT_SESSION_COLUMNS,
        ...fieldsInOrder([
          ['projectKey', schema.projects.key],
          ['issueNumber', schema.issues.number],
        ]),
      })
      .from(schema.agentSessions)
      .leftJoin(
        schema.issues,
        and(eq(schema.agentSessions.issueId, schema.issues.id), eq(schema.issues.workspaceId, ctx.workspaceId)),
      )
      .leftJoin(schema.projects, eq(schema.issues.projectId, schema.projects.id))
      .where(and(...conditions))
      .orderBy(desc(schema.agentSessions.startedAt)),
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
