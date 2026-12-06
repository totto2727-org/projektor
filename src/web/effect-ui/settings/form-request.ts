import { Effect } from 'effect'

import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { RequestServices } from '@/request.ts'
import { ScopeError } from '@/server/errors.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

export const mutationRequest = Effect.gen(function* () {
  const { request } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const [mediaType = ''] = request.headers.get('content-type')?.split(';') ?? []
  return yield* mediaType.trim().toLowerCase() === 'application/x-www-form-urlencoded'
    ? Effect.void
    : new ScopeError(HTTP_BAD_REQUEST, 'Submit the settings form from this page.')
})
