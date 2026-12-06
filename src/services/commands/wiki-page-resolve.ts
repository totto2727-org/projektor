import { and, eq, isNull } from 'drizzle-orm'
import type { SelectResultFields } from 'drizzle-orm/query-builders/select.types'
import { Predicate } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { drizzle, schema } from '#db'

import { assertProjectAccess } from './access.ts'
import { NotFoundError } from './errors.ts'
import type { ServiceCtx } from './types.ts'
import { idFirst, idOrSlugMatch } from './wiki-lookup.ts'

/*
 * PROJ-311: a wiki page is either workspace-level (no project ID, every member
 * sees it) or project-scoped (visible only when the project is granted). Writes to
 * a project-scoped page need a member/admin grant; deletes need admin.
 */
export const assertWikiPageVisible = async function assertWikiPageVisible(
  ctx: ServiceCtx,
  projectId: string | null | undefined,
): Promise<void> {
  if (Predicate.isNullish(projectId)) {
    return
  }
  // The projectId value comes from a wiki_pages row already loaded under ctx.workspaceId.
  await assertProjectAccess(ctx, projectId, {
    mode: 'read',
    notFoundMessage: 'Wiki page not found',
    projectLoadedFromWorkspaceRow: true,
  })
}

const wikiPageDetailColumns = fieldsInOrder([
  ['id', schema.wikiPages.id],
  ['slug', schema.wikiPages.slug],
  ['title', schema.wikiPages.title],
  ['content', schema.wikiPages.content],
  ['parent_id', schema.wikiPages.parentId],
  ['project_id', schema.wikiPages.projectId],
  ['updated_at', schema.wikiPages.updatedAt],
  // PROJ-488 (R6): denormalized frontmatter metadata.
  ['type', schema.wikiPages.type],
  ['tags', schema.wikiPages.tags],
  ['status', schema.wikiPages.status],
  ['verified_at', schema.wikiPages.verifiedAt],
  ['verified_by', schema.wikiPages.verifiedBy],
  ['owners', schema.wikiPages.owners],
  ['verify_interval', schema.wikiPages.verifyInterval],
  ['is_template', schema.wikiPages.isTemplate],
])

type RedirectedWikiPage = SelectResultFields<typeof wikiPageDetailColumns & Pick<typeof schema.wikiPages, 'version'>>

/*
 * PROJ-483: a slug with no live page may still be a former slug of one — recorded in
 * wiki_redirects when the page was renamed (updateWikiPage below). Redirects always
 * point at the page's current id, so this is a single hop regardless of how many
 * times the page has been renamed since.
 */
export const resolveWikiPageByRedirect = async function resolveWikiPageByRedirect(
  orm: ReturnType<typeof drizzle<typeof schema>>,
  workspaceId: string,
  oldSlug: string,
): Promise<RedirectedWikiPage | undefined> {
  const redirect = await orm
    .select({ pageId: schema.wikiRedirects.pageId })
    .from(schema.wikiRedirects)
    .where(and(eq(schema.wikiRedirects.workspaceId, workspaceId), eq(schema.wikiRedirects.oldSlug, oldSlug)))
    .get()
  return redirect
    ? orm
        .select({ ...wikiPageDetailColumns, version: schema.wikiPages.version })
        .from(schema.wikiPages)
        .where(
          and(
            eq(schema.wikiPages.id, redirect.pageId),
            eq(schema.wikiPages.workspaceId, workspaceId),
            /*
             * PROJ-496: a redirect to a page that's since been trashed does not resolve —
             * a trashed page is treated as gone, same as a hard-deleted one, until it's
             * undeleted (see the PR description for this call).
             */
            isNull(schema.wikiPages.deletedAt),
          ),
        )
        .get()
    : undefined
}

export const resolvePageByIdOrSlug = async function resolvePageByIdOrSlug(
  db: D1Database,
  idOrSlug: string,
  workspaceId: string,
): Promise<{
  id: string
  slug: string
  title: string
  content: string
  projectId: string | null
  parentId: string | null
  isTemplate: boolean
  version: number
}> {
  const orm = drizzle(db, { schema })
  const direct = await orm
    .select(
      fieldsInOrder([
        ['id', schema.wikiPages.id],
        ['slug', schema.wikiPages.slug],
        ['title', schema.wikiPages.title],
        ['content', schema.wikiPages.content],
        ['projectId', schema.wikiPages.projectId],
        ['parentId', schema.wikiPages.parentId],
        ['isTemplate', schema.wikiPages.isTemplate],
        ['version', schema.wikiPages.version],
      ]),
    )
    .from(schema.wikiPages)
    .where(
      and(
        idOrSlugMatch(idOrSlug),
        eq(schema.wikiPages.workspaceId, workspaceId),
        /*
         * PROJ-496: a trashed page is treated as gone for every normal read/write
         * entry point — only undeleteWikiPage/listWikiTrash bypass this filter.
         */
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .orderBy(idFirst(idOrSlug))
    .get()
  if (direct) {
    return direct
  }
  /*
   * PROJ-483: fall back to a redirect (old slug -> page id) so operations other
   * than getWikiPage also resolve a renamed page's previous slug rather than 404ing.
   */
  const redirected = await resolveWikiPageByRedirect(orm, workspaceId, idOrSlug)
  if (redirected) {
    return fieldsInOrder([
      ['id', redirected.id],
      ['slug', redirected.slug],
      ['title', redirected.title],
      ['content', redirected.content],
      ['projectId', redirected.project_id],
      ['parentId', redirected.parent_id],
      ['isTemplate', redirected.is_template],
      ['version', redirected.version],
    ])
  }
  throw new NotFoundError('Wiki page not found')
}
