import { ByteSize, Effect } from 'effect'
import { HttpIncomingMessage } from 'effect/http'

// A full Wiki document can expand to 6,000,000 bytes in JSON or a URL-encoded form.
const STRUCTURED_BODY_MIB = 6
export const STRUCTURED_BODY_BUDGET = ByteSize.mebibytes(STRUCTURED_BODY_MIB)

type HttpBodyMiddleware = <A, E, R>(request: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>

export const withHttpBodyBudget =
  (budget: ByteSize.ByteSize): HttpBodyMiddleware =>
  <A, E, R>(request: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    // oxlint-disable-next-line rules/no-effect-provide -- HTTP handler and route registration roots install their byte budget through this middleware.
    Effect.provideService(request, HttpIncomingMessage.MaxBodySize, budget)

export const limitStructuredHttpBody = withHttpBodyBudget(STRUCTURED_BODY_BUDGET)
