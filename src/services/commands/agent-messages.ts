import { and, asc, eq, sql } from 'drizzle-orm'
import { Array, Effect, Number, Predicate, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import { ListMessagesSchema, PostMessageSchema } from '#contracts/inputs/agent-messages.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochMilliseconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'

import { assertIssueAccess } from './access.ts'
import { assertAgentSessionAccess, touchAgentHeartbeatIfLive } from './agent-identity.ts'
import { ForbiddenError, NotFoundError, ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'

const coordinationUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

const MESSAGE_CURSOR_SEPARATOR = ':'
const CURSOR_TIMESTAMP_START = 0
const CURSOR_TIMESTAMP_RADIX = 10
const LAST_ITEM_OFFSET = -1

/*
 * PROJ-929: a post_message call that carries an already-live agentId implicitly
 * refreshes that session's heartbeat, same as claim_issue/claim_files. Gated on the
 * session being live ALREADY (status='active' AND heartbeat > cutoff) — see
 * touchAgentHeartbeatIfLive in agent-identity.ts for why an unconditional touch would
 * defeat PROJ-636 stale-holder reclaim.
 */
const toD1Statement = function toD1Statement(
  ctx: ServiceCtx,
  query: Readonly<{ sql: string; params: unknown[] }>,
): D1PreparedStatement {
  return ctx.db.prepare(query.sql).bind(...query.params)
}

/*
 * Multi-row insert chunk size for agent_messages (6 columns/row), calibrated for D1's
 * 100-bound-param cap with headroom — unlike services/sql.ts#inChunks, which is calibrated
 * for single-param IN-list queries, not multi-column inserts.
 */
const MESSAGE_INSERT_CHUNK_SIZE = 10

/*
 * PROJ-864: batched variant of postMessage for callers that fold several coordination
 * messages into their own db.batch() (e.g. file-claims' force-override notifications).
 * Unlike postMessage, this does NOT re-validate scope/agentId against the workspace and
 * does not read the inserted rows back — every field here is server-generated from data
 * the caller already resolved and validated for its own use (the issueId(s) the scopes
 * name), so there's nothing untrusted to check and nothing DB-generated to read back.
 */
export const buildPostMessageStatements = Effect.fn('buildPostMessageStatements')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  messages: Readonly<{ scope: string; agentId?: string; body: string }>[],
): Effect.fn.Return<D1PreparedStatement[], unknown, SecureRandom.SecureRandom> {
  if (Array.isReadonlyArrayEmpty(messages)) {
    return []
  }
  const now = currentEpochMilliseconds()
  const cryptoService = yield* SecureRandom.SecureRandom
  const rows = yield* Effect.forEach(messages, (message) =>
    cryptoService.uuidV4().pipe(
      Effect.map((id) => ({
        id,
        workspaceId: ctx.workspaceId,
        scope: message.scope,
        agentId: message.agentId,
        body: message.body,
        createdAt: now,
      })),
    ),
  )
  const batchCount = Math.ceil(rows.length / MESSAGE_INSERT_CHUNK_SIZE)
  return Array.makeBy(batchCount, (batchIndex): D1PreparedStatement => {
    const offset = batchIndex * MESSAGE_INSERT_CHUNK_SIZE
    const chunk = rows.slice(offset, offset + MESSAGE_INSERT_CHUNK_SIZE)
    const query = orm.insert(schema.agentMessages).values(chunk).toSQL()
    return toD1Statement(ctx, query)
  })
})

type AgentMessageRow = typeof schema.agentMessages.$inferSelect
type AgentMessage = Omit<AgentMessageRow, 'agentId'> & { agentId?: string }

const readAgentMessage = ({ agentId, ...message }: AgentMessageRow): AgentMessage => ({
  ...message,
  ...(Predicate.isNotNullish(agentId) && { agentId }),
})

interface MessagePage {
  items: AgentMessage[]
  nextCursor?: string
}

export const postMessage = Effect.fn('postMessage')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentMessage, unknown, SecureRandom.SecureRandom> {
  const result = PostMessageSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  const { scope, agentId, body } = result.data

  const orm = drizzle(ctx.db, { schema })

  if (scope.startsWith('issue:')) {
    yield* Effect.promise(async () => assertIssueAccess(ctx, scope.slice('issue:'.length), 'edit'))
  } else if (ctx.role !== 'owner' && ctx.role !== 'admin' && ctx.role !== 'member') {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }

  // If agentId given, verify the agent session belongs to this workspace
  if (isNonEmptyText(agentId)) {
    yield* Effect.promise(async () => assertAgentSessionAccess(ctx, agentId))

    // PROJ-929: refresh the poster's heartbeat, live sessions only.
    yield* Effect.promise(async () => touchAgentHeartbeatIfLive(orm, ctx, agentId))
  }

  const id = yield* coordinationUuid
  /*
   * Millisecond precision: ensures unique ordering for messages posted in rapid
   * succession (e.g., multiple SELF.fetch calls in tests within the same second).
   */
  const now = currentEpochMilliseconds()

  yield* Effect.promise(async () =>
    orm.insert(schema.agentMessages).values({
      id,
      workspaceId: ctx.workspaceId,
      scope,
      agentId,
      body,
      createdAt: now,
    }),
  )

  const row = yield* Effect.promise(async () =>
    orm.select().from(schema.agentMessages).where(eq(schema.agentMessages.id, id)).get(),
  )

  if (!row) {
    return yield* Effect.fail(new NotFoundError('Agent message not found'))
  }
  return readAgentMessage(row)
}, Effect.uninterruptible)

// Messages sharing a timestamp advance by ID in the same ascending order as the query.
const afterMessageCursor = function afterMessageCursor(cursor?: string): ReturnType<typeof sql> | undefined {
  if (Predicate.isNullish(cursor)) {
    return undefined
  }
  const sep = cursor.lastIndexOf(MESSAGE_CURSOR_SEPARATOR)
  const cursorTime = globalThis.Number.parseInt(cursor.slice(CURSOR_TIMESTAMP_START, sep), CURSOR_TIMESTAMP_RADIX)
  const cursorId = cursor.slice(sep + MESSAGE_CURSOR_SEPARATOR.length)
  return sql`(${schema.agentMessages.createdAt} > ${cursorTime} OR
				(${schema.agentMessages.createdAt} = ${cursorTime} AND ${schema.agentMessages.id} > ${cursorId}))`
}

export const listMessages = Effect.fn('listMessages')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<MessagePage, unknown> {
  const result = ListMessagesSchema.safeParse(raw)
  if (!result.success) {
    return yield* Effect.fail(new ValidationError(flattenError(result.error)))
  }
  const { scope, cursor, limit } = result.data
  if (scope.startsWith('issue:')) {
    yield* Effect.tryPromise({
      catch: identity,
      try: async () => assertIssueAccess(ctx, scope.slice('issue:'.length), 'read'),
    })
  }

  const orm = drizzle(ctx.db, { schema })

  const rows = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select()
        .from(schema.agentMessages)
        .where(
          and(
            eq(schema.agentMessages.workspaceId, ctx.workspaceId),
            eq(schema.agentMessages.scope, scope),
            afterMessageCursor(cursor),
          ),
        )
        .orderBy(asc(schema.agentMessages.createdAt), asc(schema.agentMessages.id))
        .limit(Number.increment(limit)),
  })

  const hasMore = rows.length > limit
  const items = hasMore ? Array.take(rows, limit) : rows
  const lastItem = items.at(LAST_ITEM_OFFSET)
  return {
    items: items.map((row) => readAgentMessage(row)),
    ...(hasMore && lastItem && { nextCursor: `${lastItem.createdAt}:${lastItem.id}` }),
  }
})
