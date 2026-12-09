import { Effect, Option, String, Array, Iterable, Predicate, Result, Schema } from 'effect'
import { makeCoreClient } from 'projektor/core-client'

import { apiReply } from '#api/services/reply.ts'
import type { ApiEffect } from '#api/services/reply.ts'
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
const BROADCAST_SNAPSHOT_CONCURRENCY = 8

const stringList = Schema.mutable(Schema.Array(Schema.String))
const subscriptionFilters = Schema.Struct({
  projects: Schema.optional(stringList),
  eventTypes: Schema.optional(stringList),
})
export type SubscriptionFilters = typeof subscriptionFilters.Type

const RealtimeEventSchema = Schema.Struct({
  type: Schema.String,
  workspaceId: Schema.String,
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  data: Schema.Unknown,
  timestamp: Schema.Finite,
})
const decodeRealtimeEvent = Schema.decodeEffect(Schema.fromJsonString(RealtimeEventSchema))

interface BroadcastRecipient {
  ws: WebSocket
  attachment: SocketAttachment
}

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

const applySnapshot = (
  attachment: SocketAttachment,
  snapshot: typeof ApiRealtimeSnapshot.Type,
  snapshotAt: number,
): SocketAttachment => ({
  ...attachment,
  role: snapshot.role,
  visibleProjectIds: [...snapshot.visibleProjectIds],
  snapshotAt,
})

const deliverBroadcast = (
  { ws, attachment }: BroadcastRecipient,
  snapshot: Option.Option<typeof ApiRealtimeSnapshot.Type>,
  { event, payload, now }: { event: RealtimeEvent; payload: string; now: number },
): boolean => {
  if (Option.isNone(snapshot)) {
    return false
  }
  try {
    const refreshed = applySnapshot(attachment, snapshot.value, now)
    ws.serializeAttachment(refreshed)
    if (!acceptsEvent(refreshed, event)) {
      return false
    }
    ws.send(payload)
    return true
  } catch {
    return false
  }
}

export class WorkspaceHub {
  public ctx: DurableObjectState
  public env: ApiEnv

  public constructor(ctx: DurableObjectState, env: ApiEnv) {
    this.ctx = ctx
    this.env = env
  }

  public async fetch(request: Request): Promise<Response> {
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Cloudflare Durable Object fetch boundary requires a Promise<Response>.
    return Effect.runPromise(this.fetchEffect(request))
  }

  private fetchEffect(request: Request): Effect.Effect<Response> {
    return Effect.gen({ self: this }, function* () {
      const url = new URL(request.url)
      if (url.pathname === '/broadcast' && request.method === 'POST') {
        return yield* this.handleBroadcastRequest(request)
      }

      const upgradeHeader = request.headers.get('Upgrade')
      if (upgradeHeader !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 })
      }

      const authorization = yield* this.authorizeUpgrade(request)
      if (Option.isNone(authorization)) {
        return new Response('Unauthorized', { status: 401 })
      }
      const { actor, snapshot } = authorization.value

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
    })
  }

  private handleBroadcastRequest(request: Request): Effect.Effect<Response> {
    return Effect.gen({ self: this }, function* () {
      const raw = yield* Effect.tryPromise({
        try: async () => request.text(),
        catch: (error) => error,
      })
      const event = yield* decodeRealtimeEvent(raw)
      const result = yield* this.broadcastEffect(event)
      return Response.json(result, { headers: { 'Content-Type': 'application/json' } })
    }).pipe(
      Effect.orElseSucceed(() =>
        Response.json(
          { error: 'Invalid broadcast payload' },
          { headers: { 'Content-Type': 'application/json' }, status: 400 },
        ),
      ),
    )
  }

  private authorizeUpgrade(
    request: Request,
  ): Effect.Effect<Option.Option<{ actor: CoreActor; snapshot: typeof ApiRealtimeSnapshot.Type }>> {
    return Effect.gen({ self: this }, function* () {
      const serialized = request.headers.get(CORE_ACTOR_HEADER)
      const workspaceId = request.headers.get(INTERNAL_WORKSPACE_ID_HEADER)
      if (
        Predicate.isNullish(serialized) ||
        String.isEmpty(serialized) ||
        Predicate.isNullish(workspaceId) ||
        String.isEmpty(workspaceId)
      ) {
        return Option.none()
      }
      const actorResult = decodeCoreActorHeader(serialized)
      if (Result.isFailure(actorResult)) {
        return Option.none()
      }
      const snapshot = yield* this.loadSnapshot(actorResult.success, workspaceId)
      return Option.some({ actor: actorResult.success, snapshot })
    }).pipe(Effect.orElseSucceed(() => Option.none()))
  }

  private loadSnapshot(actor: CoreActor, workspaceId: string): ApiEffect<typeof ApiRealtimeSnapshot.Type> {
    return apiReply(ApiRealtimeSnapshot, makeCoreClient(this.env.CORE).apiRealtimeSnapshot(actor, workspaceId))
  }

  private refreshSnapshot(attachment: SocketAttachment): ApiEffect<SocketAttachment> {
    return Effect.map(this.loadSnapshot(attachment.actor, attachment.workspaceId), (snapshot) =>
      applySnapshot(attachment, snapshot, currentEpochSeconds()),
    )
  }

  public async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Cloudflare Durable Object webSocketMessage boundary requires a Promise<void>.
    return Effect.runPromise(this.webSocketMessageEffect(ws, message))
  }

  private webSocketMessageEffect(ws: WebSocket, message: string | ArrayBuffer): Effect.Effect<void> {
    if (!Predicate.isString(message)) {
      return Effect.void
    }
    return Effect.gen({ self: this }, function* () {
      const data = yield* Effect.try((): unknown => JSON.parse(message))
      const stored: unknown = ws.deserializeAttachment()
      if (!isSocketAttachment(stored)) {
        return
      }

      const attachment = yield* this.refreshSnapshot(stored)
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
    }).pipe(Effect.ignore)
  }

  // oxlint-disable-next-line class-methods-use-this -- Workerd invokes this hook on the Durable Object instance; only the supplied socket requires handling.
  public webSocketClose(ws: WebSocket, code: number): void {
    const registered =
      code >= NORMAL_CLOSURE_CODE &&
      code <= LAST_REGISTERED_CLOSE_CODE &&
      ![RESERVED_CLOSE_CODE, NO_STATUS_CLOSE_CODE, ABNORMAL_CLOSURE_CODE].includes(code)
    const application = code >= FIRST_APPLICATION_CLOSE_CODE && code <= LAST_APPLICATION_CLOSE_CODE
    const replyCode = globalThis.Number.isInteger(code) && (registered || application) ? code : NORMAL_CLOSURE_CODE
    ws.close(replyCode, 'Closed')
  }

  // oxlint-disable-next-line class-methods-use-this -- Workerd invokes this hook on the Durable Object instance; only the supplied socket requires handling.
  public webSocketError(ws: WebSocket): void {
    ws.close(INTERNAL_ERROR_CLOSE_CODE, 'Internal error')
  }

  private broadcastEffect(event: RealtimeEvent): Effect.Effect<{ recipientCount: number }> {
    return Effect.gen({ self: this }, function* () {
      const sockets = this.ctx.getWebSockets()
      const payload = JSON.stringify(event)
      const eligible = globalThis.Array.from(
        Iterable.filterMap(sockets, (ws): Result.Result<BroadcastRecipient, void> => {
          try {
            const attachment: unknown = ws.deserializeAttachment()
            return isSocketAttachment(attachment) && attachment.workspaceId === event.workspaceId
              ? Result.succeed({ ws, attachment })
              : Result.failVoid
          } catch {
            return Result.failVoid
          }
        }),
      )
      const uniqueActors = new Map<string, CoreActor>()
      Iterable.forEach(eligible, ({ attachment }) => {
        const key = JSON.stringify(attachment.actor)
        if (!uniqueActors.has(key)) {
          uniqueActors.set(key, attachment.actor)
        }
      })
      const snapshots = new Map(
        yield* Effect.forEach(
          uniqueActors,
          ([key, actor]) =>
            this.loadSnapshot(actor, event.workspaceId).pipe(
              Effect.option,
              Effect.map((snapshot) => [key, snapshot] as const),
            ),
          { concurrency: BROADCAST_SNAPSHOT_CONCURRENCY },
        ),
      )
      const now = currentEpochSeconds()
      const recipientCount = eligible.filter((recipient) =>
        deliverBroadcast(recipient, snapshots.get(JSON.stringify(recipient.attachment.actor)) ?? Option.none(), {
          event,
          payload,
          now,
        }),
      ).length
      return { recipientCount }
    })
  }

  public async broadcast(event: RealtimeEvent): Promise<{ recipientCount: number }> {
    // oxlint-disable-next-line rules/no-effect-runtime-run -- Durable Object RPC boundary returns a Promise.
    return Effect.runPromise(this.broadcastEffect(event))
  }
}
