import { currentEpochSeconds } from '#contracts/time.ts'
import type { RealtimeEvent } from '#types'

import type { ServiceCtx } from './types.ts'

export type EventInput = Omit<RealtimeEvent, 'workspaceId' | 'timestamp'>

const settleBroadcast = async (delivery: Promise<Response>): Promise<Response | undefined> => {
  try {
    return await delivery
  } catch {
    // A failed broadcast must not affect the service write.
    return undefined
  }
}

/**
 * Dispatches a realtime event to the workspace's Durable Object hub.
 *
 * If WORKSPACE_HUB is not configured (e.g. 1-click or free-tier deployments),
 * this function is a no-op and completes immediately.
 *
 * @param {ServiceCtx} ctx The command context with the workspace ID and optional Durable Object binding.
 * @param {EventInput} event The event before the workspace ID and server time are added.
 */
export const broadcastWorkspaceEvent = async function broadcastWorkspaceEvent(
  ctx: ServiceCtx,
  event: EventInput,
): Promise<void> {
  if (!ctx.workspaceHub) {
    return
  }

  const fullEvent: RealtimeEvent = {
    ...event,
    workspaceId: ctx.workspaceId,
    timestamp: currentEpochSeconds(),
  }

  try {
    const stub = ctx.workspaceHub.get(ctx.workspaceHub.idFromName(ctx.workspaceId))
    const request = stub.fetch('http://do/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fullEvent),
    })
    const sendPromise = settleBroadcast(request)

    if (ctx.waitUntil) {
      ctx.waitUntil(sendPromise)
    } else {
      await sendPromise
    }
  } catch {
    // Durable Object dispatch failed or unavailable; swallow silently to preserve DB write integrity
  }
}
