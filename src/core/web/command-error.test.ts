import { Effect, Result, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationError,
  validationIssues,
} from '#commands/errors.ts'
import { coreReply, coreReplyCodec } from '#core/contract.ts'
import type { CoreProblem } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import { runTestEffect } from '#tests/run-effect.ts'

const success = Schema.Struct({ ok: Schema.Literal(true) })
const decodeReply = Schema.decodeUnknownResult(coreReplyCodec(success))
const failure = async function failure(cause: unknown): Promise<{ problem: CoreProblem; encoded: string }> {
  const rejected = Effect.fail(publicDomainFailure(cause))
  const encoded = await runTestEffect(coreReply('testBrowserCommand', success, rejected))
  const decoded = Result.getOrThrow(decodeReply(encoded))
  assert.ok(Result.isFailure(decoded), 'Expected encoded failure')
  return { problem: decoded.failure, encoded }
}
describe('private Core browser command failure boundary', () => {
  test.each([
    {
      cause: new ValidationError(validationIssues(['Name is required'], {})),
      status: 400,
      message: 'Validation failed',
      details: { formErrors: ['Name is required'], fieldErrors: {} },
    },
    {
      cause: new NotFoundError('Missing', { headings: ['Title'] }),
      status: 404,
      message: 'Missing',
      details: { headings: ['Title'] },
    },
    { cause: new ForbiddenError('Denied'), status: 403, message: 'Denied' },
    {
      cause: new ConflictError('Conflict', { currentRevisionId: 'revision' }),
      status: 409,
      message: 'Conflict',
      details: { currentRevisionId: 'revision' },
    },
    { cause: new PayloadTooLargeError(), status: 413, message: 'Payload too large' },
    { cause: new UnsupportedMediaTypeError(), status: 415, message: 'Unsupported media type' },
  ])(
    'preserves expected domain failure without credential diagnostics: $message',
    async ({ cause, status, message, details: expectedDetails }) => {
      const { problem, encoded } = await failure(cause)
      expect(problem).toMatchObject({ message, status })
      expect(problem.occurrenceId).toMatch(/^urn:uuid:/u)
      expect(problem.details).toStrictEqual(expectedDetails)
      expect(encoded).not.toContain('SQL/token')
    },
  )

  test('redacts unexpected SQL and arbitrary attached details at the origin', async () => {
    const { problem, encoded } = await failure(
      // oxlint-disable-next-line rules/require-tagged-error -- Model an untagged SQL driver rejection with arbitrary private metadata.
      Object.assign(new Error('private SQL/token/binding'), { details: { token: 'private-secret' } }),
    )
    expect(problem).toMatchObject({ message: 'An unexpected error occurred.', status: 500 })
    expect(problem).not.toHaveProperty('details')
    expect(encoded).not.toContain('private')
  })
})
