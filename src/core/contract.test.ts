import { makeRpcStub, WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import { describe, expect, test, vi } from '@effect/vitest'
import { Cause, Data, Effect, Exit, Function, Schema } from 'effect'

import { runTestEffect } from '#tests/run-effect.ts'

import { decodeCoreReply, invocationCoreBinding } from './client.ts'
import type { CorePublicError } from './contract.ts'
import { coreFailure, coreReply } from './contract.ts'

const OriginError = Data.TaggedError('OriginError')<Readonly<{ message: string }>>

const Success = Schema.Struct({ id: Schema.String })

const decodeFailure = async (wire: string): Promise<CorePublicError> => {
  const decoded = decodeCoreReply(Success, Effect.succeed(wire))
  return runTestEffect(Effect.flip(decoded))
}

describe('encoding Core replies', () => {
  test('round trips a validated success through the SDK native envelope', async () => {
    const binding = {
      load: async () => runTestEffect(coreReply('load', Success, Effect.succeed({ id: 'project' }))),
    }
    const client = makeRpcStub<{ load: () => Effect.Effect<string> }>(binding)
    const decoded = decodeCoreReply(Success, client.load())

    await expect(runTestEffect(decoded)).resolves.toStrictEqual({ id: 'project' })
  })

  test('returns only explicitly selected public failure fields', async () => {
    const publicError = coreFailure(403, 'Forbidden')
    const wire = await runTestEffect(coreReply('load', Success, Effect.fail(publicError)))
    const expected: unknown = JSON.parse(
      `{"_tag":"Failure","failure":{"status":403,"message":"Forbidden","occurrenceId":${JSON.stringify(publicError.occurrenceId)}}}`,
    )

    expect(JSON.parse(wire)).toStrictEqual(expected)

    const result = await decodeFailure(wire)

    expect(result.status).toBe(403)
    expect(result.message).toBe('Forbidden')
  })

  test('round trips distinct UUID v4 occurrence identifiers', async () => {
    const first = coreFailure(403, 'Forbidden')
    const second = coreFailure(403, 'Forbidden')
    const firstWire = await runTestEffect(coreReply('load', Success, Effect.fail(first)))
    const secondWire = await runTestEffect(coreReply('load', Success, Effect.fail(second)))
    const uuidV4 = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

    expect(first.occurrenceId).toMatch(uuidV4)
    expect(second.occurrenceId).not.toBe(first.occurrenceId)

    const firstDecoded = await decodeFailure(firstWire)
    const secondDecoded = await decodeFailure(secondWire)

    expect([firstDecoded.occurrenceId, secondDecoded.occurrenceId]).toStrictEqual([
      first.occurrenceId,
      second.occurrenceId,
    ])
  })

  test.each([
    ['checked', (secret: string) => Effect.fail(new OriginError({ message: secret }))],
    ['defect', (secret: string) => Effect.die(new OriginError({ message: secret }))],
    ['outbound codec', () => Effect.succeed({ id: 42 })],
  ] as const)('logs %s diagnostics only at the origin', async (_kind, makeEffect) => {
    const log = vi.spyOn(console, 'error').mockImplementation(Function.constVoid)
    try {
      const secret = 'private-sql-credential'
      const effect = makeEffect(secret)
      const wire = await runTestEffect(coreReply('load', Success, effect))

      expect(wire).not.toContain(secret)

      const envelope: unknown = JSON.parse(wire)

      expect(envelope).toMatchObject({ failure: { status: 500, message: 'An unexpected error occurred.' } })
      expect(envelope).toHaveProperty(['failure', 'occurrenceId'], expect.stringMatching(/^urn:uuid:/u))
      expect(log).toHaveBeenCalledOnce()
    } finally {
      log.mockRestore()
    }
  })
})

describe('validating Core reply schemas', () => {
  test('discards secret-bearing malformed peer responses', async () => {
    const secret = 'private-malformed-wire'
    const result = await decodeFailure(secret)

    expect(result.status).toBe(502)
    expect(JSON.stringify(result)).not.toContain(secret)
  })

  test('preserves only schema-validated public domain metadata', async () => {
    const error = coreFailure(409, 'Conflict', {
      kind: 'conflict',
      details: { currentRevisionId: 'revision', diff: 'public diff' },
      retryAfter: 5,
    })
    const wire = await runTestEffect(coreReply('update', Success, Effect.fail(error)))
    const result = await decodeFailure(wire)

    expect(result).toMatchObject({
      details: { currentRevisionId: 'revision', diff: 'public diff' },
      kind: 'conflict',
      retryAfter: 5,
      status: 409,
    })
  })

  test('rejects malformed success payloads without including them in the local failure', async () => {
    const wire = '{"_tag":"Success","success":{"id":{"private":"secret"}}}'
    const result = await decodeFailure(wire)

    expect(result.status).toBe(502)
    expect(JSON.stringify(result)).not.toContain('secret')
  })
})

describe('sanitizing errors at the Core origin', () => {
  test('treats mixed defect and checked failures as unexpected at the origin', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(Function.constVoid)
    try {
      const cause = Cause.combine(
        Cause.fail(coreFailure(403, 'Forbidden')),
        Cause.die(new OriginError({ message: 'private defect' })),
      )
      const wire = await runTestEffect(coreReply('load', Success, Effect.failCause(cause)))

      expect(JSON.parse(wire)).toMatchObject({ failure: { status: 500 } })
      expect(wire).not.toContain('private defect')
      expect(log).toHaveBeenCalledOnce()
    } finally {
      log.mockRestore()
    }
  })

  test('sanitizes a malformed application error instead of leaking an encoder defect', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(Function.constVoid)
    try {
      const invalid = Effect.fail(coreFailure(999, 'private bad status'))
      const wire = await runTestEffect(coreReply('load', Success, invalid))

      expect(JSON.parse(wire)).toMatchObject({ failure: { status: 500 } })
      expect(wire).not.toContain('private bad status')
      expect(log).toHaveBeenCalledOnce()
    } finally {
      log.mockRestore()
    }
  })
})

const expectSanitized = (value: unknown): void => {
  const json = JSON.stringify(value)

  expect(json).not.toContain('private detail')
  expect(json).not.toContain('invalid wire')
}

describe('handling Core client transport failures', () => {
  test('sanitizes native SDK errors before application reply decoding', async () => {
    const secret = 'private-native-error'
    const binding = {
      load: vi.fn<() => Promise<string>>().mockRejectedValue({ message: secret }),
    }
    const client = makeRpcStub<{ load: () => Effect.Effect<string> }>(binding)
    const decoded = decodeCoreReply(Success, client.load())
    const result = await runTestEffect(Effect.flip(decoded))

    expect(result.status).toBe(502)
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(result.message).toBe('The Core service is temporarily unavailable.')
  })

  test.each([
    ['transport', () => Effect.fail({ message: 'private detail' })],
    ['reply', () => Effect.succeed('invalid wire')],
  ] as const)('records safe %s correlation without copying private diagnostics', async (stage, makeInvocation) => {
    const log = vi.spyOn(console, 'error').mockImplementation(Function.constVoid)
    try {
      const invocation = makeInvocation()
      const problem = await runTestEffect(Effect.flip(decodeCoreReply(Success, invocation)))

      expect(problem).toMatchObject({ status: 502 })

      expectSanitized(problem)

      expect(log).toHaveBeenCalledWith('[core-client]', { stage, occurrenceId: problem.occurrenceId })

      expectSanitized(log.mock.calls)
    } finally {
      log.mockRestore()
    }
  })
})

describe('isolating Core invocations', () => {
  test('preserves interruption rather than returning an application failure', async () => {
    const isOnlyInterruption = Exit.match({
      onFailure: Cause.hasInterruptsOnly,
      onSuccess: Function.constFalse,
    })
    const replyEffect = coreReply('load', Success, Effect.interrupt)
    const reply = await runTestEffect(Effect.exit(replyEffect))

    expect(isOnlyInterruption(reply)).toBe(true)

    const decodeEffect = decodeCoreReply(Success, Effect.interrupt)
    const decoded = await runTestEffect(Effect.exit(decodeEffect))

    expect(isOnlyInterruption(decoded)).toBe(true)
  })

  test('resolves distinct invocation bindings after a single client construction', async () => {
    const client = makeRpcStub<{ load: () => Effect.Effect<string, never, WorkerEnvironment> }>(invocationCoreBinding)
    const invocation = (id: string): Effect.Effect<typeof Success.Type, CorePublicError> =>
      decodeCoreReply(Success, client.load()).pipe(
        // oxlint-disable-next-line rules/no-effect-provide -- Give each concurrent RPC its own native binding substitute to verify invocation isolation.
        Effect.provideService(WorkerEnvironment, {
          CORE: { load: async () => runTestEffect(coreReply('load', Success, Effect.succeed({ id }))) },
        }),
      )

    await expect(
      Promise.all(['first', 'second'].map(async (id) => runTestEffect(invocation(id)))),
    ).resolves.toStrictEqual([{ id: 'first' }, { id: 'second' }])
  })
})
