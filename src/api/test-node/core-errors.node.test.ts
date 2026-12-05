import { McpSchema } from 'effect/ai'
import { HttpServerResponse } from 'effect/http'
import { assert, describe, expect, test } from 'vite-plus/test'
import { z } from 'zod'

import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { toMcpError, toToolError } from '#api/mcp/error-adapter.ts'
import { ValidationError } from '#contracts/errors.ts'
import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { coreFailure } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'

/** Exercise the public adapters with the validated native envelope's error type. */
describe('core failures at public protocol boundaries', () => {
  test('omits HTTP field errors when the JSON body itself cannot be parsed', async () => {
    const request = new Request('https://example.test/issues', { method: 'POST', body: '{' })
    const failure = await jsonBody(request).catch((error: unknown) => error)
    const response = HttpServerResponse.toWeb(serviceErrToResponse(failure))
    expect(response.status).toBe(HTTP_BAD_REQUEST)
    await expect(response.json()).resolves.toStrictEqual({
      error: { formErrors: ['Request body must be valid JSON'] },
    })
  })

  test('preserves REST validation fields without serializing error diagnostics', async () => {
    const parse = z.object({ title: z.string() }).safeParse({ title: 42 })
    assert(!parse.success)
    const error = publicDomainFailure(new ValidationError(z.flattenError(parse.error)))
    const response = HttpServerResponse.toWeb(serviceErrToResponse(error))
    expect(response.status).toBe(HTTP_BAD_REQUEST)
    await expect(response.json()).resolves.toStrictEqual({
      error: { fieldErrors: { title: ['Invalid input: expected string, received number'] }, formErrors: [] },
    })
  })

  test('preserves REST conflict metadata and retry guidance', async () => {
    const response = HttpServerResponse.toWeb(
      serviceErrToResponse(
        coreFailure(409, 'Page changed', {
          kind: 'conflict',
          details: { currentRevisionId: 'revision-2', diff: '-old\n+new' },
          retryAfter: 3,
        }),
      ),
    )
    expect(response.status).toBe(409)
    expect(response.headers.get('Retry-After')).toBe('3')
    await expect(response.json()).resolves.toStrictEqual({
      currentRevisionId: 'revision-2',
      diff: '-old\n+new',
      error: 'Page changed',
    })
  })

  test('keeps form-only validation errors actionable over MCP without a field map', () => {
    const parse = z
      .object({ title: z.string() })
      .refine(() => false, { message: 'Invalid issue setup' })
      .safeParse({
        title: 'Example',
      })
    assert(!parse.success)
    const error = publicDomainFailure(new ValidationError(z.flattenError(parse.error)))
    expect(toMcpError(error, 'request-1')).toStrictEqual({
      code: McpSchema.INVALID_PARAMS_ERROR_CODE,
      message: 'Invalid params (Invalid issue setup)',
      data: { formErrors: ['Invalid issue setup'] },
    })
    const result = toToolError(error)
    assert(result?.isError)
    const payload: unknown = JSON.parse(result.content[0].text)
    expect(payload).toStrictEqual({ error: { code: 'validation', message: 'Invalid issue setup' } })
  })

  test('preserves meaningful typed field errors and recovery hints in MCP', () => {
    const error = coreFailure(400, 'Validation failed', {
      kind: 'validation',
      details: { formErrors: [], fieldErrors: { title: ['Required'], ignored: [] } },
    })
    expect(toMcpError(error, 'request-1')).toStrictEqual({
      code: McpSchema.INVALID_PARAMS_ERROR_CODE,
      message: 'Invalid params (title: Required)',
      data: { formErrors: [], fieldErrors: { title: ['Required'] } },
    })
    const result = toToolError(error)
    assert(result?.isError)
    const payload: unknown = JSON.parse(result.content[0].text)
    expect(payload).toStrictEqual({
      error: {
        code: 'validation',
        message: 'Invalid arguments',
        fields: { title: ['Required'] },
        hint: 'Fix title and retry.',
      },
    })
  })

  test('preserves structured conflicts without reviving remote ServiceError instances', () => {
    const error = coreFailure(409, 'Page changed', { kind: 'conflict', details: { currentRevisionId: 'revision-2' } })
    expect(toMcpError(error, 'request-2')).toMatchObject({ code: -32_000, data: { currentRevisionId: 'revision-2' } })
    expect(JSON.stringify(toToolError(error))).toContain('Re-read')
  })

  test('keeps unexpected Core failures out of actionable tool errors', () => {
    const error = coreFailure(500, 'An unexpected error occurred.')
    expect(toToolError(error)).toBeUndefined()
    expect(toMcpError(error, 'request-3')).toMatchObject({ code: -32_000, data: { requestId: 'request-3' } })
  })
})

describe('tool recovery context over MCP', () => {
  test('selects a generic permission hint without a role and a specific hint when provided', () => {
    const error = coreFailure(403, 'Permission denied', { kind: 'forbidden' })
    expect(toToolError(error)?.content[0].text).toContain('Your role does not allow this')
    expect(toToolError(error, { role: 'viewer' })?.content[0].text).toContain('Your workspace role is viewer')
  })

  test('uses the tool name only when the error message cannot identify what is missing', () => {
    const error = coreFailure(404, 'Item missing', { kind: 'not_found' })
    expect(toToolError(error)?.content[0].text).toContain('Check the id or ref')
    expect(toToolError(error, { toolName: 'get_issue' })?.content[0].text).toContain('Use search_issues')
    const missingWiki = coreFailure(404, 'Wiki page not found', { kind: 'not_found' })
    expect(toToolError(missingWiki, { toolName: 'get_issue' })?.content[0].text).toContain('Use search_wiki')
  })
})
