import { String, Predicate, Effect } from 'effect'

import type { CorePlatformServices } from '#contracts/runtime-platform.ts'
import { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'
import { coreReply } from '#core/contract.ts'
import type { CoreReply } from '#core/contract.ts'
import type { CoreEnvironment } from '#core/environment.ts'

import { webRead } from './issue-operations.ts'
import type { WebRequest } from './scope.ts'
import { loadWikiData } from './wiki-data.ts'

interface WikiSeedInput {
  workspaceId: string
  url: string
  slug?: string
  projectId?: string
}

interface WikiHandlers<R> {
  webWikiSeed: (
    request: WebRequest,
    input: WikiSeedInput,
  ) => CoreReply<R | CorePlatformServices, typeof WikiSeedDataSchema>
}

export const makeWikiHandlers = <R>(envSource: Effect.Effect<CoreEnvironment, never, R>): WikiHandlers<R> => ({
  webWikiSeed: (request, { workspaceId, url, slug, projectId }) =>
    Effect.flatMap(envSource, (env) =>
      coreReply(
        'webWikiSeed',
        WikiSeedDataSchema,
        webRead(env, { request, workspaceId, projectId }, (scope) => {
          const project =
            Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)
              ? scope.projects.find((item) => item.id === projectId && item.workspace_id === workspaceId)
              : undefined
          const { workspace } = scope.selection
          return loadWikiData(env, project ? { ...scope, selection: { kind: 'project', project, workspace } } : scope, {
            url: new URL(url),
            slug,
          })
        }),
      ),
    ),
})
