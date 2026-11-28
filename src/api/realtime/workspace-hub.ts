import { Effect, References, String, Array, Predicate, Number, Result, Schema } from 'effect'
import { makeCoreClient } from 'projektor/core-client'

import { apiReply } from '#api/services/reply.ts'
import { CoreActor, decodeCoreActorHeader } from '#contracts/api-auth.ts'
import { ApiRealtimeSnapshot } from '#contracts/api-public.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { structInOrder } from '#contracts/ordered-schema.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { CORE_ACTOR_HEADER } from '#core/contract.ts'
import type { ApiEnv, RealtimeEvent, Role } from '#types'

const NORMAL_CLOSURE_CODE = 1000
const LAST_REGISTERED_CLOSE_CODE = 1014
const RESERVED_CLOSE_CODE = 1004
const NO_STATUS_CLOSE_CODE = 1005
const ABNORMAL_CLOSURE_CODE = 1006
const FIRST_APPLICATION_CLOSE_CODE = 3000
const LAST_APPLICATION_CLOSE_CODE = 4999
const INTERNAL_ERROR_CLOSE_CODE = 1011
const TOPIC_PREFIX_START = 0
const WILDCARD_SUFFIX_START = -2

const stringList = Schema.mutable(Schema.Array(Schema.String))
const subscriptionFilters = Schema.Struct({
  projects: Schema.optional(stringList),
  eventTypes: Schema.optional(stringList),
})
export type SubscriptionFilters = typeof subscriptionFilters.Type

const socketAttachment = structInOrder([
  ['actor', CoreActor],
  ['userId', Schema.String],
  ['workspaceId', Schema.String],
  ['role', Schema.optional(ApiRealtimeSnapshot.fields.role)],
  ['visibleProjectIds', Schema.mutable(ApiRealtimeSnapshot.fields.visibleProjectIds)],
  ['subscribedAt', Schema.Number],
  ['snapshotAt', Schema.Number],
  ['filters', Schema.optional(subscriptionFilters)],
])
export type SocketAttachment = typeof socketAttachment.Type
const isSocketAttachment = Schema.is(socketAttachment)

const INTERNAL_WORKSPACE_ID_HEADER = 'X-Internal-Workspace-Id'

const isWorkspaceAdmin = function isWorkspaceAdmin(role: Role | undefined): boolean {
  return role === 'owner' || role === 'admin'
}

const acceptsEvent = function acceptsEvent(attachment: SocketAttachment, event: RealtimeEvent): boolean {
  /*
   * Server-side project visibility check: non-admins must receive only
   * events scoped to a project they can see. Missing projectId is treated
   * as "deny" for non-admins (fail-closed).
   */
  if (
    !isWorkspaceAdmin(attachment.role) &&
    (!isNonEmptyText(event.projectId) || !attachment.visibleProjectIds.includes(event.projectId))
  ) {
    return false
  }

  const { filters } = attachment

  /*
   * Apply the client-requested project filter (already intersected with
   * visibility at subscribe time, but re-checking is cheap and robust).
   */
  if (
    filters?.projects &&
    Array.isArrayNonEmpty(filters.projects) &&
    isNonEmptyText(event.projectId) &&
    !filters.projects.includes(event.projectId)
  ) {
    return false
  }

  if (filters?.eventTypes && Array.isArrayNonEmpty(filters.eventTypes)) {
    return filters.eventTypes.some((pattern) => {
      if (pattern.endsWith('.*')) {
        const prefix = pattern.slice(TOPIC_PREFIX_START, WILDCARD_SUFFIX_START)
        return event.type.startsWith(`${prefix}.`) || event.type === prefix
      }
      return pattern === event.type
    })
  }

  return true
}

const subscriptionProjects = function subscriptionProjects(
  attachment: SocketAttachment,
  projects: unknown,
): string[] | undefined {
  if (globalThis.Array.isArray(projects)) {
    const allowed = new Set(attachment.visibleProjectIds)
    return projects.filter((id) => Predicate.isString(id)).filter((id) => allowed.has(id))
  }
  // Without a client filter, non-admins still receive only their visible projects.
  return isWorkspaceAdmin(attachment.role) ? undefined : attachment.visibleProjectIds
}

export class WorkspaceHub {
  public ctx: DurableObjectState
  public env: ApiEnv

  public constructor(ctx: DurableObjectState, env: ApiEnv) {
    this.ctx = ctx
    this.env = env
  }

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/broadcast' && request.method === 'POST') {
      return this.handleBroadcastRequest(request)
    }

    const upgradeHeader = request.headers.get('Upgrade')
    if (upgradeHeader !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 })
    }

    const authorization = await this.authorizeUpgrade(request)
    if (!authorization) {
      return new Response('Unauthorized', { status: 401 })
    }
    const { actor, snapshot } = authorization

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)

    this.ctx.acceptWebSocket(server)

    const now = currentEpochSeconds()
    const initialAttachment: SocketAttachment = {
      actor,
      userId: snapshot.userId,
      workspaceId: snapshot.workspaceId,
      role: snapshot.role,
      visibleProjectIds: [...snapshot.visibleProjectIds],
      subscribedAt: now,
      snapshotAt: now,
    }
    server.serializeAttachment(initialAttachment)

    return new Response(undefined, {
      status: 101,
      webSocket: client,
    })
  }

  private async handleBroadcastRequest(request: Request): Promise<Response> {
    try {
      const event = await request.json<RealtimeEvent>()
      return Response.json(await this.broadcast(event), { headers: { 'Content-Type': 'application/json' } })
    } catch {
      return Response.json(
        { error: 'Invalid broadcast payload' },
        { headers: { 'Content-Type': 'application/json' }, status: 400 },
      )
    }
  }

  private async authorizeUpgrade(
    request: Request,
  ): Promise<{ actor: CoreActor; snapshot: typeof ApiRealtimeSnapshot.Type } | undefined> {
    try {
      const serialized = request.headers.get(CORE_ACTOR_HEADER)
      const workspaceId = request.headers.get(INTERNAL_WORKSPACE_ID_HEADER)
      if (
        Predicate.isNullish(serialized) ||
        String.isEmpty(serialized) ||
        Predicate.isNullish(workspaceId) ||
        String.isEmpty(workspaceId)
      ) {
        return undefined
      }
      const actor = Result.getOrThrow(decodeCoreActorHeader(serialized))
      const snapshot = await this.loadSnapshot(actor, workspaceId)
      return { actor, snapshot }
    } catch {
      return undefined
    }
  }

  private async loadSnapshot(actor: CoreActor, workspaceId: string): Promise<typeof ApiRealtimeSnapshot.Type> {
    return apiReply(ApiRealtimeSnapshot, makeCoreClient(this.env.CORE).apiRealtimeSnapshot(actor, workspaceId))
  }

  private async refreshSnapshot(attachment: SocketAttachment): Promise<SocketAttachment> {
    const snapshot = await this.loadSnapshot(attachment.actor, attachment.workspaceId)
    return {
      ...attachment,
      role: snapshot.role,
      visibleProjectIds: [...snapshot.visibleProjectIds],
      snapshotAt: currentEpochSeconds(),
    }
  }

  public async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (!Predicate.isString(message)) {
      return
    }

    try {
      const data: unknown = JSON.parse(message)

      const stored: unknown = ws.deserializeAttachment()
      if (!isSocketAttachment(stored)) {
        return
      }

      const attachment = await this.refreshSnapshot(stored)
      ws.serializeAttachment(attachment)

      if (!Predicate.isObject(data)) {
        return
      }
      if (data.action === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: currentEpochSeconds() }))
        return
      }

      if (data.action === 'subscribe') {
        const filters: SubscriptionFilters = {
          projects: subscriptionProjects(attachment, data.projects),
          eventTypes: globalThis.Array.isArray(data.eventTypes)
            ? data.eventTypes.filter((eventType) => Predicate.isString(eventType))
            : undefined,
        }

        ws.serializeAttachment({
          ...attachment,
          filters,
        })

        ws.send(
          JSON.stringify({
            type: 'subscribed',
            filters,
            timestamp: currentEpochSeconds(),
          }),
        )
      }
    } catch {
      // Ignore malformed client JSON
    }
  }

  // oxlint-disable-next-line class-methods-use-this, eslint/max-params, typescript/require-await -- Workerd requires four positional close arguments; async preserves Promise<void> and rejects when ws.close throws.
  public async webSocketClose(ws: WebSocket, code: number, _reason: string, _wasClean: boolean): Promise<void> {
    const registered =
      code >= NORMAL_CLOSURE_CODE &&
      code <= LAST_REGISTERED_CLOSE_CODE &&
      ![RESERVED_CLOSE_CODE, NO_STATUS_CLOSE_CODE, ABNORMAL_CLOSURE_CODE].includes(code)
    const application = code >= FIRST_APPLICATION_CLOSE_CODE && code <= LAST_APPLICATION_CLOSE_CODE
    const replyCode = globalThis.Number.isInteger(code) && (registered || application) ? code : NORMAL_CLOSURE_CODE
    ws.close(replyCode, 'Closed')
  }

  // oxlint-disable-next-line class-methods-use-this, typescript/require-await -- Workerd accepts the callback's async Promise<void> result, preserving rejection when ws.close throws.
  public async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    ws.close(INTERNAL_ERROR_CLOSE_CODE, 'Internal error')
  }

  public async broadcast(event: RealtimeEvent): Promise<{ recipientCount: number }> {
    const sockets = this.ctx.getWebSockets()
    const payload = JSON.stringify(event)
    const initialRecipientCount = 0
    const deliveries = Effect.reduce(
      sockets,
      () => initialRecipientCount,
      (count, ws) =>
        Effect.catchCause(
          Effect.suspend(() => {
            const attachment: unknown = ws.deserializeAttachment()
            if (!isSocketAttachment(attachment) || attachment.workspaceId !== event.workspaceId) {
              return Effect.succeed(count)
            }
            return Effect.map(Effect.promise(this.refreshSnapshot.bind(this, attachment)), (refreshed) => {
              ws.serializeAttachment(refreshed)
              if (!acceptsEvent(refreshed, event)) {
                return count
              }
              ws.send(payload)
              return Number.increment(count)
            })
          }),
          () => Effect.succeed(count),
        ),
    )
    // Even a long run of foreign sockets is skipped synchronously before the first refresh.
    // oxlint-disable-next-line rules/no-effect-runtime-run -- The Durable Object RPC awaits one run for the whole broadcast and returns its delivery count.
    const recipientCount = await Effect.runPromise(
      Effect.provideService(deliveries, References.PreventSchedulerYield, true),
    )
    return { recipientCount }
  }
}
