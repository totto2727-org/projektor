import { Effect, Predicate } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { SQLITE_TRUE } from '#db'

import { assertProjectAccess } from './access.ts'
import type { ForbiddenError } from './errors.ts'
import { NotFoundError } from './errors.ts'
import findWikiPageByIdOrSlugQuery from './sql/find-wiki-page-by-id-or-slug.sql'
import findWikiPageByRedirectSlugQuery from './sql/find-wiki-page-by-redirect-slug.sql'
import type { ServiceCtx } from './types.ts'

export const assertWikiPageVisible = Effect.fn('assertWikiPageVisible')(function* (
  ctx: ServiceCtx,
  projectId: string | null | undefined,
): Effect.fn.Return<void, ForbiddenError | NotFoundError> {
  if (Predicate.isNullish(projectId)) {
    return
  }
  yield* assertProjectAccess(ctx, projectId, {
    mode: 'read',
    notFoundMessage: 'Wiki page not found',
    projectLoadedFromWorkspaceRow: true,
  })
})

export interface ResolvedWikiPage {
  id: string
  slug: string
  title: string
  content: string
  projectId: string | null
  parentId: string | null
  isTemplate: boolean
  version: number
}

const mapResolvedPage = (row: {
  id: string
  slug: string
  title: string
  content: string
  projectId: string | null
  parentId: string | null
  isTemplate: number
  version: number
}): ResolvedWikiPage =>
  fieldsInOrder([
    ['id', row.id],
    ['slug', row.slug],
    ['title', row.title],
    ['content', row.content],
    ['projectId', row.projectId],
    ['parentId', row.parentId],
    ['isTemplate', row.isTemplate === SQLITE_TRUE],
    ['version', row.version],
  ])

export const findPageByIdOrSlug = async function findPageByIdOrSlug(
  db: D1Database,
  idOrSlug: string,
  workspaceId: string,
): Promise<ResolvedWikiPage | undefined> {
  const direct = await findWikiPageByIdOrSlugQuery.run(db, { idOrSlug, workspaceId })
  if (direct) {
    return mapResolvedPage(direct)
  }
  const redirected = await findWikiPageByRedirectSlugQuery.run(db, {
    oldSlug: idOrSlug,
    pageWorkspaceId: workspaceId,
    redirectWorkspaceId: workspaceId,
  })
  return redirected ? mapResolvedPage(redirected) : undefined
}

export const resolvePageByIdOrSlug = async function resolvePageByIdOrSlug(
  db: D1Database,
  idOrSlug: string,
  workspaceId: string,
): Promise<ResolvedWikiPage> {
  const page = await findPageByIdOrSlug(db, idOrSlug, workspaceId)
  if (!page) {
    throw new NotFoundError('Wiki page not found')
  }
  return page
}
