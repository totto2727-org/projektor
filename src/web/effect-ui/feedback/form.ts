import { Effect } from 'effect'

import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import { RequestServices } from '@/request.ts'
import { ScopeError } from '@/server/errors.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

export const requireFormMutation = Effect.gen(function* () {
  const { request } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const [type] = (request.headers.get('content-type') ?? '').split(';')
  const mediaType = type.trim().toLowerCase()
  if (mediaType !== 'application/x-www-form-urlencoded') {
    yield* new ScopeError(HTTP_BAD_REQUEST, 'Submit the feedback form from this page.')
  }
})
