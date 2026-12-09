import type { Effect } from 'effect'
import type { CorePublicError } from 'projektor/core-client'

export type ApiEffect<A> = Effect.Effect<A, CorePublicError>
