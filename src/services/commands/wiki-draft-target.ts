import { Effect, Predicate } from 'effect'

import { d1Commands } from '#db/reylo.ts'

import { assertProjectAccess } from './access.ts'
import type { ForbiddenError } from './errors.ts'
import { NotFoundError } from './errors.ts'
import findWikiPageByIdOrSlugQuery from './sql/find-wiki-page-by-id-or-slug.sql'
import findWikiPageByRedirectSlugQuery from './sql/find-wiki-page-by-redirect-slug.sql'
import type { ServiceCtx } from './types.ts'

interface ResolvedDraftTarget {
  id: string
  slug: string
}

export const resolveDraftTarget = Effect.fn('resolveDraftTarget')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
): Effect.fn.Return<ResolvedDraftTarget, ForbiddenError | NotFoundError> {
  const commands = d1Commands(ctx.db)
  const direct = yield* commands.run(findWikiPageByIdOrSlugQuery, { idOrSlug, workspaceId: ctx.workspaceId })
  const page =
    direct ??
    (yield* commands.run(findWikiPageByRedirectSlugQuery, {
      oldSlug: idOrSlug,
      pageWorkspaceId: ctx.workspaceId,
      redirectWorkspaceId: ctx.workspaceId,
    }))
  if (!page) {
    return yield* Effect.fail(new NotFoundError('Wiki page not found'))
  }

  if (Predicate.isNotNullish(page.projectId)) {
    yield* assertProjectAccess(ctx, page.projectId, {
      mode: 'read',
      notFoundMessage: 'Wiki page not found',
      projectLoadedFromWorkspaceRow: true,
    })
  }
  return { id: page.id, slug: page.slug }
})
