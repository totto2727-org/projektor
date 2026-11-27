import { Effect } from 'effect'

import { dataError } from '#contracts/web-data.ts'

import { ScopeError } from './errors.ts'
import type { ApiError } from './errors.ts'

export {
  authorizeDataEntity,
  dataError,
  requireAuthenticatedDataSession,
  requireBrowserDataRequest,
  requireDataProject,
  requireDataWorkspace,
} from '#contracts/web-data.ts'

export const checkedPageRead = function checkedPageRead<A>(read: () => A): Effect.Effect<A, ApiError | ScopeError> {
  return Effect.try({ catch: (cause) => (cause instanceof ScopeError ? cause : dataError(cause)), try: read })
}
