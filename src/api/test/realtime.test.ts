import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { Hono } from 'hono'
import { assert, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { WorkspaceHub } from '#api/realtime/workspace-hub.ts'
import type { SocketAttachment } from '#api/realtime/workspace-hub.ts'
import { realtimeRouter } from '#api/routes/realtime.ts'
import { createIssue } from '#commands/issues.ts'
import { broadcastWorkspaceEvent } from '#commands/realtime.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import type { CoreActor } from '#core/authorization.ts'
import { CORE_ACTOR_HEADER } from '#core/contract.ts'
import { runTestCrypto } from '#tests/run-crypto.ts'
import type { ApiEnv, HonoEnv, RealtimeEvent } from '#types'

import { env } from './fixture-api.ts'
import {
  createFixtureServiceContext,
  authHeaders,
  hashToken,
  seedGroupGrant,
  seedProject,
  seedWorkspaceRoles,
} from './helpers.ts'

const isIssueCreatedBroadcast = function isIssueCreatedBroadcast(call: Parameters<typeof globalThis.fetch>): boolean {
  const [url, init] = call
  return (
    call.length === 2 &&
    url === 'http://do/broadcast' &&
    init?.method === 'POST' &&
    isNonEmptyText(init.body) &&
    init.body.includes('"type":"issue.created"')
  )
}

const actorFor = function actorFor(token: string): CoreActor {
  return { requestUrl: 'http://localhost/api/realtime', method: 'GET', bearer: token }
}

// Socket doubles retain attachments across messages, like hibernating native sockets.
interface Socket extends WebSocket {
  send: ReturnType<typeof vi.fn<(message: string) => void>>
  serializeAttachment: ReturnType<typeof vi.fn<(next: SocketAttachment) => void>>
  deserializeAttachment: ReturnType<typeof vi.fn<() => SocketAttachment>>
  close: ReturnType<typeof vi.fn<WebSocket['close']>>
}
const socket = function socket(initial: SocketAttachment): Socket {
  const attachment = { current: initial }
  const pair = new WebSocketPair()
  return Object.assign(pair[1], {
    send: vi.fn<(message: string) => void>(),
    serializeAttachment: vi.fn<(next: SocketAttachment) => void>((next: SocketAttachment) => {
      attachment.current = next
    }),
    deserializeAttachment: vi.fn<() => SocketAttachment>(() => attachment.current),
    close: vi.fn<WebSocket['close']>(),
  })
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The native API test project binds CORE to the session proxy and FIXTURE_WORKSPACE_HUB to the configured workspace Durable Object.
const apiBindings = env as typeof env & Pick<ApiEnv, 'CORE'> & { FIXTURE_WORKSPACE_HUB: DurableObjectNamespace }

const socketClosed = async (client: WebSocket): Promise<CloseEvent> => {
  const closed = Promise.withResolvers<CloseEvent>()
  client.addEventListener('close', closed.resolve, { once: true })
  return closed.promise
}

const hubFor = function hubFor(sockets: Socket[] = []): {
  hub: WorkspaceHub
  state: {
    acceptWebSocket: ReturnType<typeof vi.fn<(ws: WebSocket) => void>>
    getWebSockets: ReturnType<typeof vi.fn<(tag?: string) => Socket[]>>
  }
} {
  const state = {
    acceptWebSocket: vi.fn<(ws: WebSocket) => void>(),
    getWebSockets: vi.fn<(tag?: string) => Socket[]>(() => sockets),
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only workerd can construct a DurableObjectState; these tests observe its accepted and hibernating sockets.
  const hub = new WorkspaceHub(state as unknown as DurableObjectState, apiBindings)
  return { hub, state }
}

interface RealtimeFixture {
  roles: Awaited<ReturnType<typeof seedWorkspaceRoles>>
  projectId: string
  otherProjectId: string
}

const setupRealtime = async function setupRealtime(scenario: RealtimeFixture): Promise<void> {
  const roles = await seedWorkspaceRoles()
  const result = await seedProject(roles.workspace.id, 'SEEN')
  const projectId = result.id
  const resolvedValue = await seedProject(roles.workspace.id, 'OTHER')
  const otherProjectId = resolvedValue.id
  await seedGroupGrant(roles.workspace.id, roles.member.user.id, projectId, 'member')
  await seedGroupGrant(roles.workspace.id, roles.viewer.user.id, otherProjectId, 'viewer')
  scenario.roles = roles
  scenario.projectId = projectId
  scenario.otherProjectId = otherProjectId
}
const attachmentFor = function attachmentFor(
  scenario: RealtimeFixture,
  principal: 'owner' | 'member' | 'viewer' = 'member',
  overrides: Partial<SocketAttachment> = {},
): SocketAttachment {
  return {
    actor: actorFor(scenario.roles[principal].token),
    userId: scenario.roles[principal].user.id,
    workspaceId: scenario.roles.workspace.id,
    role: principal,
    visibleProjectIds: principal === 'viewer' ? [scenario.otherProjectId] : [scenario.projectId],
    subscribedAt: 1,
    snapshotAt: 1,
    ...overrides,
  }
}

const upgradeRequest = function upgradeRequest(
  scenario: RealtimeFixture,
  token: string,
): Request<unknown, CfProperties> {
  return new Request('http://localhost/realtime', {
    headers: {
      Upgrade: 'websocket',
      [CORE_ACTOR_HEADER]: JSON.stringify(actorFor(token)),
      'X-Internal-Workspace-Id': scenario.roles.workspace.id,
    },
  })
}

const event = function event(scenario: RealtimeFixture, overrides: Partial<RealtimeEvent> = {}): RealtimeEvent {
  return {
    type: 'issue.created',
    workspaceId: scenario.roles.workspace.id,
    projectId: scenario.projectId,
    data: { id: 'issue-123' },
    timestamp: currentEpochSeconds(),
    ...overrides,
  }
}

describe('realtime WebSockets (Opt-In)', () => {
  beforeEach<RealtimeFixture>(setupRealtime)

  test<RealtimeFixture>('returns 501 when WORKSPACE_HUB is not configured (graceful degradation)', async (scenario) => {
    const app = new Hono<HonoEnv>()
    app.route('/api', realtimeRouter)
    const unconfigured = { ...apiBindings, WORKSPACE_HUB: undefined }
    const executionContext = createExecutionContext()
    const response = await app.request(
      `http://localhost/api/workspaces/${scenario.roles.workspace.slug}/realtime`,
      { headers: { ...authHeaders(scenario.roles.owner.token, scenario.roles.workspace.slug), Upgrade: 'websocket' } },
      unconfigured,
      executionContext,
    )
    await waitOnExecutionContext(executionContext)
    expect(response.status).toBe(501)
    await expect(response.json()).resolves.toStrictEqual({
      error:
        'Realtime WebSockets are not enabled on this instance. Configure WORKSPACE_HUB in wrangler.toml to enable.',
    })
  })

  test<RealtimeFixture>('completes an authenticated native Hub connection and close handshake when configured', async (scenario) => {
    const app = new Hono<HonoEnv>()
    app.route('/api', realtimeRouter)
    const configured = {
      ...apiBindings,
      WORKSPACE_HUB: apiBindings.FIXTURE_WORKSPACE_HUB,
    }
    const executionContext = createExecutionContext()
    const response = await app.request(
      `http://localhost/api/workspaces/${scenario.roles.workspace.slug}/realtime`,
      { headers: { ...authHeaders(scenario.roles.owner.token, scenario.roles.workspace.slug), Upgrade: 'websocket' } },
      configured,
      executionContext,
    )
    await waitOnExecutionContext(executionContext)
    expect(response.status).toBe(101)
    const client = response.webSocket
    assert(client, 'Expected an upgraded WebSocket')
    client.accept()
    const closed = socketClosed(client)
    client.close(1000, 'Finished')
    await expect(closed).resolves.toMatchObject({ code: 1000 })
  })

  test<RealtimeFixture>('broadcastWorkspaceEvent is a silent no-op when WORKSPACE_HUB is undefined', async (scenario) => {
    const ctx = createFixtureServiceContext({
      workspaceId: scenario.roles.workspace.id,
      userId: scenario.roles.owner.user.id,
    })
    await expect(
      broadcastWorkspaceEvent(ctx, { type: 'issue.created', projectId: scenario.projectId, data: { id: 'test-id' } }),
    ).resolves.toBeUndefined()
  })
})

describe('socket upgrade authorization', () => {
  beforeEach<RealtimeFixture>(setupRealtime)

  test<RealtimeFixture>('rejects WebSocket upgrades without a Core actor even when legacy identity headers claim owner', async (scenario) => {
    const { hub, state } = hubFor()
    const response = await hub.fetch(
      new Request('http://localhost/realtime', {
        headers: {
          Upgrade: 'websocket',
          'X-Internal-User-Id': scenario.roles.owner.user.id,
          'X-Internal-Workspace-Id': scenario.roles.workspace.id,
          'X-Internal-Role': 'owner',
        },
      }),
    )
    expect(response.status).toBe(401)
    expect(state.acceptWebSocket).not.toHaveBeenCalled()
  })

  test('requires a WebSocket upgrade before accepting a connection', async () => {
    const { hub, state } = hubFor()
    const result = await hub.fetch(new Request('http://localhost/realtime'))
    expect(result.status).toBe(426)
    expect(state.acceptWebSocket).not.toHaveBeenCalled()
  })

  test<RealtimeFixture>('computes member visibility from current Core grants rather than forged owner headers', async (scenario) => {
    const { hub, state } = hubFor()
    const request = upgradeRequest(scenario, scenario.roles.member.token)
    request.headers.set('X-Internal-User-Id', scenario.roles.owner.user.id)
    request.headers.set('X-Internal-Role', 'owner')
    const response = await hub.fetch(request)
    expect(response.status).toBe(101)
    expect(state.acceptWebSocket).toHaveBeenCalledOnce()
    const [[accepted]] = state.acceptWebSocket.mock.calls
    expect(accepted.deserializeAttachment()).toMatchObject({
      actor: actorFor(scenario.roles.member.token),
      userId: scenario.roles.member.user.id,
      workspaceId: scenario.roles.workspace.id,
      role: 'member',
      visibleProjectIds: [scenario.projectId],
    })
  })

  test<RealtimeFixture>('computes all project IDs for an owner on upgrade', async (scenario) => {
    const { hub, state } = hubFor()
    const resolvedValue = await hub.fetch(upgradeRequest(scenario, scenario.roles.owner.token))
    expect(resolvedValue.status).toBe(101)
    const [[accepted]] = state.acceptWebSocket.mock.calls
    const attachment: unknown = accepted.deserializeAttachment()
    expect(attachment).toHaveProperty('role', 'owner')
    expect(attachment).toHaveProperty(
      'visibleProjectIds',
      expect.arrayContaining([scenario.projectId, scenario.otherProjectId]),
    )
    expect(attachment).toHaveProperty('visibleProjectIds.length', 2)
  })

  test<RealtimeFixture>('rejects a revoked credential before accepting a socket', async (scenario) => {
    await env.DB.prepare('DELETE FROM api_tokens WHERE token_hash = ?')
      .bind(await hashToken(scenario.roles.member.token))
      .run()
    const { hub, state } = hubFor()
    const response = await hub.fetch(upgradeRequest(scenario, scenario.roles.member.token))
    expect(response.status).toBe(401)
    expect(state.acceptWebSocket).not.toHaveBeenCalled()
  })
})

describe('socket subscriptions and visibility', () => {
  beforeEach<RealtimeFixture>(setupRealtime)

  test<RealtimeFixture>('responds to ping after refreshing a stale visibility snapshot', async (scenario) => {
    const ws = socket(attachmentFor(scenario, 'member', { visibleProjectIds: [] }))
    const { hub } = hubFor()
    await hub.webSocketMessage(ws, JSON.stringify({ action: 'ping' }))
    expect(ws.serializeAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member', visibleProjectIds: [scenario.projectId] }),
    )
    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('"type":"pong"'))
  })

  test<RealtimeFixture>('intersects subscriptions with current project grants', async (scenario) => {
    const ws = socket(attachmentFor(scenario))
    const { hub } = hubFor()
    await hub.webSocketMessage(
      ws,
      JSON.stringify({
        action: 'subscribe',
        projects: [scenario.projectId, scenario.otherProjectId],
        eventTypes: ['issue.*'],
      }),
    )
    expect(ws.deserializeAttachment().filters).toStrictEqual({
      eventTypes: ['issue.*'],
      projects: [scenario.projectId],
    })
    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('"type":"subscribed"'))
  })

  test<RealtimeFixture>('defaults a member subscription without a project filter to current visible projects', async (scenario) => {
    const ws = socket(attachmentFor(scenario))
    const { hub } = hubFor()
    await hub.webSocketMessage(ws, JSON.stringify({ action: 'subscribe' }))
    expect(ws.deserializeAttachment().filters).toStrictEqual({ eventTypes: undefined, projects: [scenario.projectId] })
  })

  test<RealtimeFixture>('broadcasts to matching subscriptions and filters other projects and event types', async (scenario) => {
    const matching = socket(
      attachmentFor(scenario, 'member', { filters: { projects: [scenario.projectId], eventTypes: ['issue.*'] } }),
    )
    const otherProject = socket(
      attachmentFor(scenario, 'viewer', { filters: { projects: [scenario.otherProjectId], eventTypes: ['issue.*'] } }),
    )
    const otherType = socket(
      attachmentFor(scenario, 'member', { filters: { projects: [scenario.projectId], eventTypes: ['comment.*'] } }),
    )
    const { hub } = hubFor([matching, otherProject, otherType])
    const broadcast = event(scenario)
    await expect(hub.broadcast(broadcast)).resolves.toStrictEqual({ recipientCount: 1 })
    expect(matching.send).toHaveBeenCalledWith(JSON.stringify(broadcast))
    expect(otherProject.send).not.toHaveBeenCalled()
    expect(otherType.send).not.toHaveBeenCalled()
  })

  test<RealtimeFixture>('enforces current server-side visibility without a client filter', async (scenario) => {
    const allowed = socket(attachmentFor(scenario))
    const forbidden = socket(attachmentFor(scenario, 'viewer'))
    const admin = socket(attachmentFor(scenario, 'owner'))
    const { hub } = hubFor([allowed, forbidden, admin])
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 2 })
    expect(allowed.send).toHaveBeenCalledOnce()
    expect(forbidden.send).not.toHaveBeenCalled()
    expect(admin.send).toHaveBeenCalledOnce()
  })

  test<RealtimeFixture>('does not trust a cached project list or client filter over current grants', async (scenario) => {
    const ws = socket(
      attachmentFor(scenario, 'viewer', {
        visibleProjectIds: [scenario.projectId],
        filters: { projects: [scenario.projectId] },
      }),
    )
    const { hub } = hubFor([ws])
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 0 })
    expect(ws.deserializeAttachment().visibleProjectIds).toStrictEqual([scenario.otherProjectId])
    expect(ws.send).not.toHaveBeenCalled()
  })

  test<RealtimeFixture>('fails closed for non-admins when an event has no projectId', async (scenario) => {
    const member = socket(attachmentFor(scenario))
    const admin = socket(attachmentFor(scenario, 'owner'))
    const { hub } = hubFor([member, admin])
    await expect(
      hub.broadcast(event(scenario, { type: 'workspace.announcement', projectId: undefined })),
    ).resolves.toStrictEqual({
      recipientCount: 1,
    })
    expect(member.send).not.toHaveBeenCalled()
    expect(admin.send).toHaveBeenCalledOnce()
  })
})

describe('socket membership and credential revocation', () => {
  beforeEach<RealtimeFixture>(setupRealtime)

  test<RealtimeFixture>('denies a removed admin without sending a pong or a later workspace broadcast', async (scenario) => {
    const ws = socket(attachmentFor(scenario, 'owner'))
    const { hub } = hubFor([ws])
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 1 })
    ws.send.mockClear()
    await env.DB.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
      .bind(scenario.roles.workspace.id, scenario.roles.owner.user.id)
      .run()
    await hub.webSocketMessage(ws, JSON.stringify({ action: 'ping' }))
    expect(ws.send).not.toHaveBeenCalled()
    await expect(
      hub.broadcast(event(scenario, { type: 'workspace.event', projectId: undefined })),
    ).resolves.toStrictEqual({
      recipientCount: 0,
    })
    expect(ws.send).not.toHaveBeenCalled()
  })

  test<RealtimeFixture>('drops a revoked grant on a passive socket immediately without a ping or stale-snapshot delay', async (scenario) => {
    const ws = socket(attachmentFor(scenario, 'member', { snapshotAt: currentEpochSeconds() }))
    const { hub } = hubFor([ws])
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 1 })
    ws.send.mockClear()
    await env.DB.prepare(
      'DELETE FROM group_project_grants WHERE project_id = ? AND group_id IN (SELECT group_id FROM user_group_members WHERE user_id = ?)',
    )
      .bind(scenario.projectId, scenario.roles.member.user.id)
      .run()
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 0 })
    expect(ws.deserializeAttachment().visibleProjectIds).toStrictEqual([])
    expect(ws.send).not.toHaveBeenCalled()
  })

  test<RealtimeFixture>('denies passive broadcasts immediately after token revocation', async (scenario) => {
    const ws = socket(attachmentFor(scenario, 'owner', { snapshotAt: currentEpochSeconds() }))
    const { hub } = hubFor([ws])
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 1 })
    ws.send.mockClear()
    await env.DB.prepare('DELETE FROM api_tokens WHERE token_hash = ?')
      .bind(await hashToken(scenario.roles.owner.token))
      .run()
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 0 })
    expect(ws.send).not.toHaveBeenCalled()
  })

  test<RealtimeFixture>('drops cached elevated access immediately after an owner is demoted', async (scenario) => {
    const ws = socket(
      attachmentFor(scenario, 'owner', { visibleProjectIds: [scenario.projectId, scenario.otherProjectId] }),
    )
    const { hub } = hubFor([ws])
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 1 })
    ws.send.mockClear()
    await env.DB.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?')
      .bind('member', scenario.roles.workspace.id, scenario.roles.owner.user.id)
      .run()
    await expect(hub.broadcast(event(scenario))).resolves.toStrictEqual({ recipientCount: 0 })
    expect(ws.deserializeAttachment()).toMatchObject({ role: 'member', visibleProjectIds: [] })
    expect(ws.send).not.toHaveBeenCalled()
  })

  test<RealtimeFixture>('dispatches a broadcast event when creating an issue with a WORKSPACE_HUB stub', async (scenario) => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        Response.json({ recipientCount: 1 }, { headers: { 'Content-Type': 'text/plain;charset=UTF-8' } }),
      )
    const namespace = {
      idFromName: vi.fn<(name: string) => string>().mockReturnValue('mock-do-id'),
      get: vi.fn<(id: string) => { fetch: typeof fetchMock }>().mockReturnValue({ fetch: fetchMock }),
    }
    const ctx = {
      ...createFixtureServiceContext({
        workspaceId: scenario.roles.workspace.id,
        userId: scenario.roles.owner.user.id,
        role: 'owner',
      }),
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The workerd namespace returns a branded stub; this case records the outgoing issue broadcast fetch.
      workspaceHub: namespace as unknown as DurableObjectNamespace,
    }
    const created = await runTestCrypto(
      createIssue(ctx, { projectId: scenario.projectId, title: 'Realtime test issue' }),
    )
    expect(isNonEmptyText(created.id)).toBe(true)
    expect(fetchMock.mock.calls.some(isIssueCreatedBroadcast)).toBe(true)
  })
})

describe('covers WorkspaceHub native WebSocket close handling', () => {
  test.each([
    [1000, 1000],
    [1001, 1001],
    [1011, 1011],
    [3000, 3000],
    [4999, 4999],
    [1004, 1000],
    [1005, 1000],
    [1006, 1000],
    [1015, 1000],
    [1016, 1000],
    [2000, 1000],
    [2999, 1000],
    [5000, 1000],
  ])('answers peer close code %i with sendable code %i', async (peerCode, expectedCode) => {
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    client.accept()
    server.accept()
    const closed = socketClosed(client)
    const { hub } = hubFor()
    try {
      await expect(hub.webSocketClose(server, peerCode, 'Peer disconnected', false)).resolves.toBeUndefined()
      await expect(closed).resolves.toMatchObject({ code: expectedCode, reason: 'Closed' })
    } finally {
      client.close(1000, 'Finished')
      server.close(1000, 'Finished')
    }
  })
})
