import { Effect } from 'effect'

import { getWorkspaceBrand } from '#commands/workspaces.ts'
import { HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { WorkspaceBrand } from '#contracts/web-brand.ts'
import { coreFailure, coreReply } from '#core/contract.ts'
import type { CoreReply } from '#core/contract.ts'
import { publicDomainFailure } from '#core/domain-errors.ts'
import type { CoreEnvironment } from '#core/environment.ts'

import { loadBrowserScope } from './authentication.ts'
import type { WebRequest } from './scope.ts'

interface BrandHandlers<R> {
  browserWorkspaceBrand: (
    request: WebRequest,
    workspaceSlug: string,
  ) => CoreReply<R | CorePlatformServices, typeof WorkspaceBrand>
}

export const makeBrandHandlers = <R>(envSource: Effect.Effect<CoreEnvironment, never, R>): BrandHandlers<R> => ({
  browserWorkspaceBrand: (request: WebRequest, workspaceSlug: string) =>
    coreReply(
      'browserWorkspaceBrand',
      WorkspaceBrand,
      Effect.gen(function* () {
        const env = yield* envSource
        const scope = yield* loadBrowserScope(env, request, {
          workspaceHint: workspaceSlug,
          projectHint: '',
          requireWorkspace: true,
        })
        if (scope.selection.kind !== 'workspace' && scope.selection.kind !== 'project') {
          return yield* coreFailure(HTTP_FORBIDDEN, 'Selected workspace is not accessible.')
        }
        const { workspace } = scope.selection
        return yield* getWorkspaceBrand({ db: env.DB, workspaceId: workspace.id }, workspace.slug).pipe(
          Effect.mapError(publicDomainFailure),
        )
      }),
    ),
})
