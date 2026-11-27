import { and, eq, inArray, isNull } from 'drizzle-orm'
import { Array, Iterable, Predicate, String } from 'effect'

import { drizzle, schema } from '#db'

import { selectInChunks } from './commands/sql.ts'

interface ExportDatabase {
  db: D1Database
  workspaceId: string
}

const pageColumns = {
  id: schema.wikiPages.id,
  slug: schema.wikiPages.slug,
  title: schema.wikiPages.title,
  content: schema.wikiPages.content,
}
const rootColumns = { ...pageColumns, projectId: schema.wikiPages.projectId }

export interface ExportedPage {
  id: string
  slug: string
  title: string
  content: string
}

/*
 * Mirrors wiki.ts's resolvePageByIdOrSlug direct-match branch (no redirect chasing —
 * this is an export utility, not a citation path that needs stale-link tolerance).
 */
export const findExportRoot = async function findExportRoot(
  ctx: ExportDatabase,
  idOrSlug: string,
): Promise<(ExportedPage & { projectId: string | null }) | undefined> {
  const orm = drizzle(ctx.db, { schema })
  const row = await orm
    .select(rootColumns)
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        eq(schema.wikiPages.id, idOrSlug),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .get()
  if (row) {
    return row
  }
  return orm
    .select(rootColumns)
    .from(schema.wikiPages)
    .where(
      and(
        eq(schema.wikiPages.workspaceId, ctx.workspaceId),
        eq(schema.wikiPages.slug, idOrSlug),
        isNull(schema.wikiPages.deletedAt),
      ),
    )
    .get()
}

type ChildPage = Pick<ExportedPage, 'id'> & { projectId: string | null }

export const childPageLookup = function childPageLookup(
  ctx: ExportDatabase,
): (parents: string[]) => Promise<ChildPage[]> {
  const orm = drizzle(ctx.db, { schema })
  return async (parents) =>
    selectInChunks(orm, parents, (chunk) =>
      orm
        .select({ id: schema.wikiPages.id, projectId: schema.wikiPages.projectId })
        .from(schema.wikiPages)
        .where(
          and(
            inArray(schema.wikiPages.parentId, chunk),
            eq(schema.wikiPages.workspaceId, ctx.workspaceId),
            isNull(schema.wikiPages.deletedAt),
          ),
        ),
    )
}

export const pagesByIds = async function pagesByIds(ctx: ExportDatabase, ids: string[]): Promise<ExportedPage[]> {
  const orm = drizzle(ctx.db, { schema })
  return selectInChunks(orm, ids, (chunk) =>
    orm
      .select(pageColumns)
      .from(schema.wikiPages)
      .where(
        and(
          inArray(schema.wikiPages.id, chunk),
          eq(schema.wikiPages.workspaceId, ctx.workspaceId),
          isNull(schema.wikiPages.deletedAt),
        ),
      ),
  )
}

/*
 * PROJ-426-style: only `kind: "file"` attachments carry a real R2 object (wiki_ref
 * pointer attachments have an empty r2_key and nothing to zip).
 */
export const collectAttachments = async function collectAttachments(
  ctx: ExportDatabase,
  pages: Readonly<ExportedPage[]>,
): Promise<{ pageSlug: string; filename: string; r2Key: string; size: number }[]> {
  if (Array.isReadonlyArrayEmpty(pages)) {
    return []
  }
  const orm = drizzle(ctx.db, { schema })
  const bySlug = new Map<string, string>()
  Iterable.forEach(pages, (page) => {
    bySlug.set(page.id, page.slug)
  })
  const pageIds = pages.map((page) => page.id)

  const rows = await selectInChunks(orm, pageIds, (chunk) =>
    orm
      .select({
        entityId: schema.attachments.entityId,
        filename: schema.attachments.filename,
        r2Key: schema.attachments.r2Key,
        size: schema.attachments.size,
      })
      .from(schema.attachments)
      .where(
        and(
          eq(schema.attachments.workspaceId, ctx.workspaceId),
          eq(schema.attachments.entityType, 'wiki_page'),
          inArray(schema.attachments.entityId, chunk),
          eq(schema.attachments.kind, 'file'),
        ),
      ),
  )

  return rows
    .filter((row) => row.r2Key)
    .map((row) => ({
      pageSlug: bySlug.get(row.entityId) ?? row.entityId,
      filename: row.filename,
      r2Key: row.r2Key,
      size: row.size,
    }))
}

export const pagesInSpace = async function pagesInSpace(
  ctx: ExportDatabase,
  projectId: string | null | undefined,
  limit: number,
): Promise<ExportedPage[]> {
  const orm = drizzle(ctx.db, { schema })
  return (
    orm
      .select(pageColumns)
      .from(schema.wikiPages)
      .where(
        and(
          eq(schema.wikiPages.workspaceId, ctx.workspaceId),
          // PROJ-813: trashed pages never leave the workspace via export.
          isNull(schema.wikiPages.deletedAt),
          Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)
            ? eq(schema.wikiPages.projectId, projectId)
            : isNull(schema.wikiPages.projectId),
        ),
      )
      /*
       * Fetch one row past the cap so an oversized space can be rejected here, before
       * content bodies for the full (potentially huge) page set are ever loaded.
       */
      .limit(limit)
  )
}
