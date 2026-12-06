import { Effect, Result, Schema } from 'effect'
import { decodeCoreReply } from 'projektor/core-client'
import type { CorePublicError } from 'projektor/core-client'
import { expect } from 'vite-plus/test'

import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { resetRateLimits } from '#api/test/rate-limit-reset.ts'
import {
  HTTP_BAD_REQUEST,
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_OK,
  HTTP_UNAUTHORIZED,
} from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'

export const apiBase = 'http://localhost'
export const replayTimeoutMs = 90_000
export const bootstrapSecret = 'test-bootstrap-secret-do-not-use-in-production'
export const loopbackRedirect = 'http://127.0.0.1:41234/callback'
export const externalRedirect = 'https://client.example/callback'

export interface StepEmitter {
  record: (action: Record<string, unknown>, outcome: string) => void
}

const stepIncrement = 1

export const makeEmitter = (scenario: string): StepEmitter => {
  const counter = { next: 0 }
  return {
    record: (action, outcome) => {
      const step = counter.next
      counter.next = step + stepIncrement
      // oxlint-disable-next-line no-console -- Emit observed runtime transitions for external FSL oracle comparison.
      console.log(`PROJEKTOR_DISC ${JSON.stringify({ action, outcome, scenario, step })}`)
    },
  }
}

export const nativeApi = async (url: string, init?: RequestInit): Promise<Response> => {
  await resetRateLimits()
  return fetchNativeApi(url, init)
}

export const postJson = async (url: string, headers: HeadersInit, body: unknown): Promise<Response> =>
  nativeApi(url, requestOptionsWithBody('POST', headers, JSON.stringify(body)))

export const expectStatus = async (url: string, init: RequestInit | undefined, status: number): Promise<Response> => {
  const res = await nativeApi(url, init)
  expect(res.status).toBe(status)
  return res
}

const statusMap = new Map<number, string>([
  [HTTP_CREATED, 'Created'],
  [HTTP_OK, 'MetricOk'],
  [HTTP_UNAUTHORIZED, 'Unauthorized'],
  [HTTP_FORBIDDEN, 'Forbidden'],
  [HTTP_NOT_FOUND, 'NotFound'],
  [HTTP_BAD_REQUEST, 'InvalidMetadata'],
])

export const mapMetricStatus = (status: number): string => statusMap.get(status) ?? `Unexpected_${String(status)}`

type CoreWireEffect = Effect.Effect<string, CorePublicError>

export const runCoreOk = async (effect: CoreWireEffect): Promise<unknown> => {
  await resetRateLimits()
  return runTestEffect(decodeCoreReply(Schema.Unknown, effect))
}

export const runCoreStatus = async (effect: CoreWireEffect): Promise<number> => {
  await resetRateLimits()
  const exit = await runTestEffect(Effect.result(decodeCoreReply(Schema.Unknown, effect)))
  return Result.isSuccess(exit) ? HTTP_OK : exit.failure.status
}
