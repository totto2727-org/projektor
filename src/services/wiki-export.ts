import { Array, Effect, Iterable, Predicate, String } from 'effect'

import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import findExportRootByIdSql from './sql/find-export-root-by-id.sql'
import findExportRootBySlugSql from './sql/find-export-root-by-slug.sql'
import listExportAttachmentsSql from './sql/list-export-attachments.sql'
import listExportChildPagesSql from './sql/list-export-child-pages.sql'
import listExportPagesByIdsSql from './sql/list-export-pages-by-ids.sql'
import listExportPagesInProjectSql from './sql/list-export-pages-in-project.sql'
import listExportPagesInWorkspaceSql from './sql/list-export-pages-in-workspace.sql'

interface ExportDatabase {
  db: D1Database
  workspaceId: string
}

export interface ExportedPage {
  id: string
  slug: string
  title: string
  content: string
}

export interface ExportedAttachment {
  pageSlug: string
  filename: string
  r2Key: string
  size: number
}

export const findExportRoot = function findExportRoot(
  ctx: ExportDatabase,
  idOrSlug: string,
): Effect.Effect<(ExportedPage & { projectId: string | null }) | undefined, DataQueryError> {
  const queries = d1Queries(ctx.db)
  return queries
    .run('findExportRootById', findExportRootByIdSql, { id: idOrSlug, workspaceId: ctx.workspaceId })
    .pipe(
      Effect.flatMap((row) =>
        row
          ? Effect.succeed(row)
          : queries
              .run('findExportRootBySlug', findExportRootBySlugSql, { slug: idOrSlug, workspaceId: ctx.workspaceId })
              .pipe(Effect.map((bySlug) => bySlug ?? undefined)),
      ),
    )
}

type ChildPage = Pick<ExportedPage, 'id'> & { projectId: string | null }

export const listExportChildPages = function listExportChildPages(
  ctx: ExportDatabase,
  parents: string[],
): Effect.Effect<ChildPage[], DataQueryError> {
  if (Array.isReadonlyArrayEmpty(parents)) {
    return Effect.succeed([])
  }
  return d1Queries(ctx.db).run('listExportChildPages', listExportChildPagesSql, {
    parentIdsJson: JSON.stringify(parents),
    workspaceId: ctx.workspaceId,
  })
}

export const pagesByIds = function pagesByIds(
  ctx: ExportDatabase,
  ids: string[],
): Effect.Effect<ExportedPage[], DataQueryError> {
  if (Array.isReadonlyArrayEmpty(ids)) {
    return Effect.succeed([])
  }
  return d1Queries(ctx.db).run('pagesByIds', listExportPagesByIdsSql, {
    idsJson: JSON.stringify(ids),
    workspaceId: ctx.workspaceId,
  })
}

/*
 * PROJ-426-style: only `kind: "file"` attachments carry a real R2 object (wiki_ref
 * pointer attachments have an empty r2_key and nothing to zip).
 */
export const collectAttachments = function collectAttachments(
  ctx: ExportDatabase,
  pages: ExportedPage[],
): Effect.Effect<ExportedAttachment[], DataQueryError> {
  if (Array.isReadonlyArrayEmpty(pages)) {
    return Effect.succeed([])
  }
  const bySlug = new Map<string, string>()
  Iterable.forEach(pages, (page) => {
    bySlug.set(page.id, page.slug)
  })
  const pageIds = pages.map((page) => page.id)

  return d1Queries(ctx.db)
    .run('collectAttachments', listExportAttachmentsSql, {
      pageIdsJson: JSON.stringify(pageIds),
      workspaceId: ctx.workspaceId,
    })
    .pipe(
      Effect.map((rows) =>
        rows
          .filter((row) => row.r2Key)
          .map((row) => ({
            filename: row.filename,
            pageSlug: bySlug.get(row.entityId) ?? row.entityId,
            r2Key: row.r2Key,
            size: row.size,
          })),
      ),
    )
}

export const pagesInSpace = function pagesInSpace(
  ctx: ExportDatabase,
  projectId: string | null | undefined,
  limit: number,
): Effect.Effect<ExportedPage[], DataQueryError> {
  const queries = d1Queries(ctx.db)
  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)) {
    return queries.run('pagesInSpace', listExportPagesInProjectSql, {
      limit,
      projectId,
      workspaceId: ctx.workspaceId,
    })
  }
  return queries.run('pagesInSpace', listExportPagesInWorkspaceSql, {
    limit,
    workspaceId: ctx.workspaceId,
  })
}
