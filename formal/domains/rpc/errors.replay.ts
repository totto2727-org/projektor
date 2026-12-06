import { assert, describe, expect, test } from '@effect/vitest'
import { Cause, Effect, Exit, Option, Result, Schema } from 'effect'

import { HTTP_CONFLICT } from '#contracts/http-status.ts'
import { decodeCoreReply } from '#core/client.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CorePublicError } from '#core/contract.ts'
import { runTestEffect } from '#tests/run-effect.ts'

const Request = Schema.Struct({
  side: Schema.Literals(['CallerA', 'CallerB']),
  origin: Schema.Literals([
    'ValidValue',
    'ValidProblem',
    'Unexpected',
    'BadSuccess',
    'InvalidProblem',
    'InterruptOnly',
  ]),
  delivery: Schema.Literals(['Delivered', 'TransportLost', 'WireWrong', 'Interrupted']),
})
const decode = Schema.decodeEffect(Schema.fromJsonString(Request))
const SUCCESS = Schema.Struct({ id: Schema.String })
const invalidStatus = 999
const retrySeconds = 5
const origin = (input: typeof Request.Type): Effect.Effect<unknown, unknown> => {
  switch (input.origin) {
    case 'ValidValue': {
      return Effect.succeed({ id: input.side })
    }
    case 'ValidProblem': {
      return Effect.fail(
        coreFailure(HTTP_CONFLICT, 'Conflict', {
          kind: 'conflict',
          details: { resource: 'fixture' },
          retryAfter: retrySeconds,
        }),
      )
    }
    case 'BadSuccess': {
      return Effect.succeed({ id: 42 })
    }
    case 'InvalidProblem': {
      return Effect.fail(coreFailure(invalidStatus, 'private invalid domain status'))
    }
    case 'Unexpected': {
      return Effect.die('private origin defect')
    }
    case 'InterruptOnly': {
      return Effect.interrupt
    }
    default: {
      return assert.fail('Unknown origin')
    }
  }
}
const deliver = (delivery: (typeof Request.Type)['delivery'], wire: string): Effect.Effect<string, string> => {
  switch (delivery) {
    case 'TransportLost': {
      return Effect.fail('private transport diagnostic')
    }
    case 'WireWrong': {
      return Effect.succeed('not a Core response')
    }
    case 'Interrupted': {
      return Effect.interrupt
    }
    case 'Delivered': {
      return Effect.succeed(wire)
    }
    default: {
      return assert.fail('Unknown delivery')
    }
  }
}
const observeFailure = (cause: Cause.Cause<CorePublicError>): object => {
  if (Cause.hasInterruptsOnly(cause)) {
    return { cancelled: true }
  }
  const failure = Cause.findError(cause)
  if (Result.isFailure(failure)) {
    return assert.fail('A non-domain cause reached the caller')
  }
  const { status, message, kind, details, retryAfter, occurrenceId } = failure.success
  expect(occurrenceId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/iu)
  return { status, message, kind, details, retryAfter }
}
const observe = async (input: typeof Request.Type): Promise<object> => {
  const encoded = coreReply('fixture', SUCCESS, origin(input))
  const delivered = Effect.flatMap(encoded, (wire) => deliver(input.delivery, wire))
  const exit = await runTestEffect(Effect.exit(decodeCoreReply(SUCCESS, delivered)))
  return Exit.match(exit, { onFailure: observeFailure, onSuccess: (value) => ({ success: value.id }) })
}
const emit = (input: typeof Request.Type, observed: object): void => {
  // oxlint-disable-next-line no-console -- The separate oracle compares each normalized observation, not test output text.
  console.log(`PROJEKTOR_RPC ${JSON.stringify({ case: input, observed })}`)
}
const capture = import.meta.glob<string>('./rpc-requests.tmp.ndjson', { eager: true, query: '?raw', import: 'default' })

const readRequests = (): string[] => {
  const raw = Option.fromNullishOr(capture['./rpc-requests.tmp.ndjson'])
  if (Option.isNone(raw)) {
    assert.fail('Missing generated RPC inputs')
  }
  return raw.value.trim().split('\n')
}

describe('private Core contract', () => {
  test('reports Core codec and transport observations without importing expected outcomes', async () => {
    expect.hasAssertions()
    const requests = readRequests()
    await Promise.all(
      requests.map(async (line) => {
        const input = await runTestEffect(decode(line))
        emit(input, await observe(input))
      }),
    )
  })
})
