import { describe, expect, test } from '@effect/vitest'
import { Data } from 'effect'
import { HttpServerResponse } from 'effect/http'

import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { toMcpError } from '#api/mcp/error-adapter.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '#commands/errors.ts'
import { isServiceError } from '#contracts/errors.ts'

describe('covers ValidationError', () => {
  test('carries the flattened validation issues and a fixed message', () => {
    const issues = { formErrors: ['bad'], fieldErrors: { title: ['required'] } }
    const err = new ValidationError(issues)

    expect(err.kind).toBe('validation')
    expect(err.message).toBe('Validation failed')
    expect(err.issues).toStrictEqual(issues)
    expect(isServiceError(err)).toBe(true)
  })
})

describe('covers NotFoundError', () => {
  test('defaults to a generic message', () => {
    const err = new NotFoundError()

    expect(err.kind).toBe('not_found')
    expect(err.message).toBe('Not found')
  })

  test('accepts a custom message', () => {
    const err = new NotFoundError('Issue not found')

    expect(err.message).toBe('Issue not found')
  })
})

describe('covers ForbiddenError', () => {
  test('defaults to a generic message', () => {
    const err = new ForbiddenError()

    expect(err.kind).toBe('forbidden')
    expect(err.message).toBe('Forbidden')
  })

  test('accepts a custom message', () => {
    const err = new ForbiddenError('Not a workspace member')

    expect(err.message).toBe('Not a workspace member')
  })
})

describe('covers ConflictError', () => {
  test('defaults to a generic message', () => {
    const err = new ConflictError()

    expect(err.kind).toBe('conflict')
    expect(err.message).toBe('Conflict')
  })

  test('accepts a custom message', () => {
    const err = new ConflictError('Slug already taken')

    expect(err.message).toBe('Slug already taken')
  })
})

/*
 * The adapters key off `err.kind` (ServiceError) / `instanceof` to decide what a
 * caller is allowed to see, so a regression there is a silent info leak or a
 * wrong HTTP/JSON-RPC status. Cover both surfaces directly here.
 */
describe('http/error-adapter: serviceErrToResponse', () => {
  test('maps ValidationError to 400 with the issues payload', async () => {
    const issues = { formErrors: [], fieldErrors: { name: ['required'] } }
    const res = HttpServerResponse.toWeb(serviceErrToResponse(new ValidationError(issues)))

    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toStrictEqual({ error: issues })
  })

  test('maps NotFoundError to 404 with the message', async () => {
    const res = HttpServerResponse.toWeb(serviceErrToResponse(new NotFoundError('Issue not found')))

    expect(res.status).toBe(404)
    await expect(res.json()).resolves.toStrictEqual({ error: 'Issue not found' })
  })

  test('maps ForbiddenError to 403 with the message', async () => {
    const res = HttpServerResponse.toWeb(serviceErrToResponse(new ForbiddenError('nope')))

    expect(res.status).toBe(403)
    await expect(res.json()).resolves.toStrictEqual({ error: 'nope' })
  })

  test('maps ConflictError to 409 with the message', async () => {
    const res = HttpServerResponse.toWeb(serviceErrToResponse(new ConflictError('taken')))

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toStrictEqual({ error: 'taken' })
  })

  test("rethrows anything that isn't a ServiceError", async () => {
    const failure = { message: 'boom', details: 'private driver diagnostic' }

    await expect(Promise.try(() => serviceErrToResponse(failure))).rejects.toBe(failure)
  })
})

describe('mcp/error-adapter: toMcpError', () => {
  /*
   * PROJ-508: previously the validation issues were dropped entirely so an MCP caller had
   * no way to learn why its params were rejected. They're deliberately client-facing
   * (field names + validation messages, never internals), so they now travel in the
   * JSON-RPC 2.0 `error.data` member instead.
   */
  test('maps ValidationError to -32602 with the issues in error.data and a message summary', () => {
    const issues = { formErrors: ['ambiguous heading'] }
    const result = toMcpError(new ValidationError(issues), 'req-1')

    expect(result).toStrictEqual({
      code: -32_602,
      data: issues,
      message: 'Invalid params (ambiguous heading)',
    })
  })

  test('maps NotFoundError to -32000 with its client-facing message', () => {
    expect(toMcpError(new NotFoundError('Issue not found'), 'req-1')).toStrictEqual({
      code: -32_000,
      message: 'Issue not found',
    })
  })

  /*
   * PROJ-508: structured NotFoundError.details (e.g. patch_wiki_page's currentHeadings)
   * used to be JSON-encoded into `message` as a workaround; now it travels in `data`,
   * with a bounded human-readable summary also folded into `message` as a fallback for
   * MCP hosts that don't surface `data` to the calling model.
   */
  test('maps a NotFoundError with details to -32000 with the details in error.data and a message summary', () => {
    const result = toMcpError(
      new NotFoundError("Heading 'Nope' not found", { currentHeadings: ['Alpha', 'Beta'] }),
      'req-1',
    )

    expect(result).toStrictEqual({
      code: -32_000,
      data: { currentHeadings: ['Alpha', 'Beta'] },
      message: "Heading 'Nope' not found (currentHeadings: Alpha, Beta)",
    })
  })

  /*
   * PROJ-508: an empty details object must be treated the same as no details at all —
   * omit `data` (per the JSON-RPC 2.0 contract) rather than sending `data: {}`.
   */
  test('treats an empty NotFoundError.details object as no details', () => {
    // oxlint-disable-next-line rules/no-empty-object -- An explicitly empty details record is the legacy NotFoundError shape under test.
    expect(toMcpError(new NotFoundError('Issue not found', {}), 'req-1')).toStrictEqual({
      code: -32_000,
      message: 'Issue not found',
    })
  })

  test('maps ForbiddenError to -32000 with its client-facing message', () => {
    expect(toMcpError(new ForbiddenError('Not allowed'), 'req-1')).toStrictEqual({
      code: -32_000,
      message: 'Not allowed',
    })
  })
})

describe('conflicts and internal MCP errors', () => {
  const ConflictLookalike = Data.TaggedClass('ConflictError')<{
    kind: 'conflict'
    message: string
    details: string
  }>

  test('maps ConflictError to -32000 with its client-facing message', () => {
    expect(toMcpError(new ConflictError('Slug taken'), 'req-1')).toStrictEqual({
      code: -32_000,
      message: 'Slug taken',
    })
  })

  /*
   * PROJ-508: structured ConflictError.details (e.g. wiki's optimistic-lock
   * currentRevisionId + diff) used to be JSON-encoded into `message` as a workaround
   * (PROJ-484); now it travels in `data`, with a bounded human-readable summary also
   * folded into `message` as a fallback for MCP hosts that don't surface `data`.
   */
  test('maps a ConflictError with details to -32000 with the details in error.data and a message summary', () => {
    const result = toMcpError(
      new ConflictError('Revision conflict', { currentRevisionId: 'rev-2', diff: '...' }),
      'req-1',
    )

    expect(result).toStrictEqual({
      code: -32_000,
      data: { currentRevisionId: 'rev-2', diff: '...' },
      message: 'Revision conflict (currentRevisionId: rev-2; diff: ...)',
    })
  })

  /*
   * PROJ-508: a long diff shouldn't blow up the message with unbounded text — the
   * summary folded into `message` is truncated; `data` still carries the full value.
   */
  test('truncates a long detail value in the message summary but not in error.data', () => {
    const longDiff = 'x'.repeat(500)
    const result = toMcpError(new ConflictError('Revision conflict', { diff: longDiff }), 'req-1')

    expect(result.data).toStrictEqual({ diff: longDiff })
    expect(result.message.length).toBeLessThan(150)
    expect(result.message).toContain('diff: xxx')
  })

  /*
   * PROJ-508: an empty details object must be treated the same as no details at all —
   * omit `data` (per the JSON-RPC 2.0 contract) rather than sending `data: {}`.
   */
  test('treats an empty ConflictError.details object as no details', () => {
    // oxlint-disable-next-line rules/no-empty-object -- An explicitly empty details record is the legacy ConflictError shape under test.
    expect(toMcpError(new ConflictError('Slug taken', {}), 'req-1')).toStrictEqual({
      code: -32_000,
      message: 'Slug taken',
    })
  })

  test('maps a non-ServiceError to a generic internal error carrying the request id, not the raw message', () => {
    const lookalike = new ConflictLookalike({
      kind: 'conflict',
      message: 'stack trace with secrets',
      details: 'private driver diagnostic',
    })
    const result = toMcpError(lookalike, 'req-42')

    expect(result.code).toBe(-32_000)
    expect(result.message).toBe('Internal error (request: req-42)')
    expect(result.message).not.toContain('stack trace with secrets')
    expect(result.data).toStrictEqual({ requestId: 'req-42' })
  })
})
