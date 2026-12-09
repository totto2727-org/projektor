import { Predicate } from 'effect'

import { assertProjectAccess } from './access.ts'
import { NotFoundError } from './errors.ts'
import findWikiPageByIdOrSlugQuery from './sql/find-wiki-page-by-id-or-slug.sql'
import findWikiPageByRedirectSlugQuery from './sql/find-wiki-page-by-redirect-slug.sql'
import type { ServiceCtx } from './types.ts'

interface ResolvedDraftTarget {
  id: string
  slug: string
}

export const resolveDraftTarget = async function resolveDraftTarget(
  ctx: ServiceCtx,
  idOrSlug: string,
): Promise<ResolvedDraftTarget> {
  const direct = await findWikiPageByIdOrSlugQuery.run(ctx.db, { idOrSlug, workspaceId: ctx.workspaceId })
  const page =
    direct ??
    (await findWikiPageByRedirectSlugQuery.run(ctx.db, {
      oldSlug: idOrSlug,
      pageWorkspaceId: ctx.workspaceId,
      redirectWorkspaceId: ctx.workspaceId,
    }))
  if (!page) {
    throw new NotFoundError('Wiki page not found')
  }

  if (Predicate.isNotNullish(page.projectId)) {
    await assertProjectAccess(ctx, page.projectId, {
      mode: 'read',
      notFoundMessage: 'Wiki page not found',
      projectLoadedFromWorkspaceRow: true,
    })
  }
  return { id: page.id, slug: page.slug }
}
