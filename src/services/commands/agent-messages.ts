import { Array, Effect, Number, Predicate, Schema, identity } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { ListMessagesSchema, PostMessageSchema } from '#contracts/inputs/agent-messages.ts'
import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochMilliseconds } from '#contracts/time.ts'
import { d1Commands, sqlNullable } from '#db/reylo.ts'

import { assertIssueAccess } from './access.ts'
import { assertAgentSessionAccess, touchAgentHeartbeatIfLive } from './agent-identity.ts'
import { ForbiddenError, NotFoundError } from './errors.ts'
import findAgentMessageByIdQuery from './sql/find-agent-message-by-id.sql'
import insertAgentMessageQuery from './sql/insert-agent-message.sql'
import listAgentMessagesAfterCursorQuery from './sql/list-agent-messages-after-cursor.sql'
import listAgentMessagesQuery from './sql/list-agent-messages.sql'
import type { ServiceCtx } from './types.ts'

const coordinationUuid = SecureRandom.SecureRandom.use((service) => service.uuidV4())

const MESSAGE_CURSOR_SEPARATOR = ':'
const CURSOR_TIMESTAMP_START = 0
const CURSOR_TIMESTAMP_RADIX = 10
const LAST_ITEM_OFFSET = -1

// 6 cols/row x 10 rows = 60 params (< 100 D1 bind cap).
const MESSAGE_INSERT_CHUNK_SIZE = 10

export const buildPostMessageStatements = Effect.fn('buildPostMessageStatements')(function* (
  ctx: ServiceCtx,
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
        agentId: sqlNullable(message.agentId),
        body: message.body,
        createdAt: now,
        id,
        scope: message.scope,
        workspaceId: ctx.workspaceId,
      })),
    ),
  )
  const batchCount = Math.ceil(rows.length / MESSAGE_INSERT_CHUNK_SIZE)
  return Array.makeBy(batchCount, (batchIndex): D1PreparedStatement => {
    const offset = batchIndex * MESSAGE_INSERT_CHUNK_SIZE
    const rowChunk = rows.slice(offset, offset + MESSAGE_INSERT_CHUNK_SIZE)
    const placeholders = rowChunk.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')
    const params = rowChunk.flatMap((row) => [row.id, row.workspaceId, row.scope, row.agentId, row.body, row.createdAt])
    return ctx.db
      .prepare(
        `INSERT INTO agent_messages (id, workspace_id, scope, agent_id, body, created_at) VALUES ${placeholders}`,
      )
      .bind(...params)
  })
})

interface AgentMessageRow {
  id: string | null
  workspaceId: string
  scope: string
  agentId: string | null
  body: string
  createdAt: number
}
type AgentMessage = Omit<AgentMessageRow, 'id' | 'agentId'> & { id: string; agentId?: string }

const readAgentMessage = ({ id, agentId, ...message }: AgentMessageRow): AgentMessage => ({
  ...message,
  id: id ?? '',
  ...(Predicate.isNotNullish(agentId) && { agentId }),
})

interface MessagePage {
  items: AgentMessage[]
  nextCursor?: string
}

const decodePostMessage = Schema.decodeUnknownResult(PostMessageSchema)
const decodeListMessages = Schema.decodeUnknownResult(ListMessagesSchema)

export const postMessage = Effect.fn('postMessage')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<AgentMessage, unknown, SecureRandom.SecureRandom> {
  const { scope, agentId, body } = yield* decodeEffectWith(decodePostMessage, raw)

  if (scope.startsWith('issue:')) {
    yield* Effect.tryPromise({
      catch: identity,
      try: async () => assertIssueAccess(ctx, scope.slice('issue:'.length), 'edit'),
    })
  } else if (ctx.role !== 'owner' && ctx.role !== 'admin' && ctx.role !== 'member') {
    return yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }

  if (isNonEmptyText(agentId)) {
    yield* Effect.tryPromise({ catch: identity, try: async () => assertAgentSessionAccess(ctx, agentId) })
    yield* Effect.promise(async () => touchAgentHeartbeatIfLive(ctx, agentId))
  }

  const id = yield* coordinationUuid
  const now = currentEpochMilliseconds()
  const commands = d1Commands(ctx.db)

  yield* commands.run(insertAgentMessageQuery, {
    agentId: sqlNullable(agentId),
    body,
    createdAt: now,
    id,
    scope,
    workspaceId: ctx.workspaceId,
  })

  const row = yield* commands.run(findAgentMessageByIdQuery, { id })
  if (!row) {
    return yield* Effect.fail(new NotFoundError('Agent message not found'))
  }
  return readAgentMessage(row)
}, Effect.uninterruptible)

const parseMessageCursor = function parseMessageCursor(cursor: string): { cursorTime: number; cursorId: string } {
  const sep = cursor.lastIndexOf(MESSAGE_CURSOR_SEPARATOR)
  return {
    cursorId: cursor.slice(sep + MESSAGE_CURSOR_SEPARATOR.length),
    cursorTime: globalThis.Number.parseInt(cursor.slice(CURSOR_TIMESTAMP_START, sep), CURSOR_TIMESTAMP_RADIX),
  }
}

export const listMessages = Effect.fn('listMessages')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<MessagePage, unknown> {
  const { scope, cursor, limit } = yield* decodeEffectWith(decodeListMessages, raw)
  if (scope.startsWith('issue:')) {
    yield* Effect.tryPromise({
      catch: identity,
      try: async () => assertIssueAccess(ctx, scope.slice('issue:'.length), 'read'),
    })
  }

  const commands = d1Commands(ctx.db)
  const queryLimit = Number.increment(limit)
  const rows = Predicate.isNotNullish(cursor)
    ? yield* commands.run(listAgentMessagesAfterCursorQuery, {
        ...parseMessageCursor(cursor),
        limit: queryLimit,
        scope,
        workspaceId: ctx.workspaceId,
      })
    : yield* commands.run(listAgentMessagesQuery, {
        limit: queryLimit,
        scope,
        workspaceId: ctx.workspaceId,
      })

  const hasMore = rows.length > limit
  const items = hasMore ? Array.take(rows, limit) : rows
  const lastItem = items.at(LAST_ITEM_OFFSET)
  return {
    items: items.map((row) => readAgentMessage(row)),
    ...(hasMore && lastItem && { nextCursor: `${lastItem.createdAt}:${lastItem.id}` }),
  }
})
