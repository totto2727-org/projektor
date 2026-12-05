import { HttpServerResponse } from 'effect/http'
import { describe, expect, test } from 'vite-plus/test'

import { jsonBody } from '#api/http/body.ts'
import { serviceErrToResponse } from '#api/http/error-adapter.ts'
import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { MarkWikiNotificationsReadInputSchema, WatchWikiPageInputSchema } from '#contracts/inputs/wiki.ts'

const request = (body?: string): Request => new Request('https://example.test/api/wiki', { method: 'POST', body })

describe('optional Wiki JSON request bodies', () => {
  test.each([undefined, ''])('treats %j as omitted without defaulting to a notification mutation', async (body) => {
    const input = await jsonBody(request(body), 'optional')
    expect(input).toBeUndefined()
    expect(WatchWikiPageInputSchema.safeParse(input).success).toBe(true)
    expect(MarkWikiNotificationsReadInputSchema.safeParse(input).success).toBe(false)
  })

  test.each(['{', ' ', '\uFEFF'])(
    'returns a validation error instead of defaulting malformed JSON %j',
    async (body) => {
      const failure = await jsonBody(request(body), 'optional').catch((error: unknown) => error)
      const response = HttpServerResponse.toWeb(serviceErrToResponse(failure))
      expect(response.status).toBe(HTTP_BAD_REQUEST)
      await expect(response.json()).resolves.toStrictEqual({
        error: { formErrors: ['Request body must be valid JSON'] },
      })
    },
  )

  test('keeps explicit JSON separate from an absent or malformed body', async () => {
    const watchInput = await jsonBody(request('{"subtree":true}'), 'optional')
    const readInput = await jsonBody(request('{"all":true}'), 'optional')
    expect(WatchWikiPageInputSchema.parse(watchInput)).toStrictEqual({ subtree: true })
    expect(MarkWikiNotificationsReadInputSchema.parse(readInput)).toStrictEqual({ kind: 'all' })
    expect(MarkWikiNotificationsReadInputSchema.parse({ ids: ['notice'] })).toStrictEqual({
      kind: 'ids',
      ids: ['notice'],
    })
  })
})
