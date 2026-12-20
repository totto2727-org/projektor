import { Array, Effect, Predicate } from 'effect'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { d1Queries, runDynamicD1All } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import findWikiPageByIdWithVersionSql from './sql/find-wiki-page-by-id-with-version.sql'
import findWikiPageDirectSql from './sql/find-wiki-page-direct.sql'
import findWikiRedirectSql from './sql/find-wiki-redirect.sql'
import getLatestWikiRevisionIdSql from './sql/get-latest-wiki-revision-id.sql'
import getWikiDraftSql from './sql/get-wiki-draft.sql'
import getWikiRevisionSql from './sql/get-wiki-revision.sql'
import listWikiRevisionsSql from './sql/list-wiki-revisions.sql'
import {
  WIKI_SUMMARY_COLUMNS,
  appendWikiSearchFilters,
  buildScopeWhere,
  decodeWikiDetail,
  decodeWikiSearchRow,
  decodeWikiSummary,
} from './wiki-query-helpers.ts'
import type {
  RawWikiSummaryRow,
  WikiListOptions,
  WikiPageDetail,
  WikiPageOptions,
  WikiPageSummary,
  WikiScopeOptions,
  WikiSearchOptions,
  WikiSearchResult,
  WikiSearchRow,
} from './wiki-query-helpers.ts'

export type {
  WikiListOptions,
  WikiPageOptions,
  WikiPageSummary,
  WikiScopeOptions,
  WikiSearchOptions,
  WikiSearchResult,
} from './wiki-query-helpers.ts'

export interface WikiDraft {
  title: string
  content: string
  baseRevisionId: string | undefined
  updatedAt: number
}

type RedirectedWikiPage = WikiPageDetail & { version: number }

interface TrashedWikiPage {
  id: string
  slug: string
  title: string
  parent_id: string | undefined
  project_id: string | undefined
  deleted_at?: number
}

interface StaleWikiPage {
  id: string
  slug: string
  title: string
  project_id: string | undefined
  status: string | undefined
  verified_at: number | undefined
  verified_by: string | undefined
  verify_interval: number | undefined
  updated_at: number
}

export const listWikiPages = function listWikiPages(
  db: D1Database,
  workspaceId: string,
  opts?: WikiListOptions,
): Effect.Effect<WikiPageSummary[], DataQueryError> {
  const { clauses, params } = buildScopeWhere(workspaceId, opts)
  if (isNonEmptyText(opts?.parentId)) {
    clauses.push('wiki_pages.parent_id = ?')
    params.push(opts.parentId)
  }
  if (isNonEmptyText(opts?.type)) {
    clauses.push('wiki_pages.type = ?')
    params.push(opts.type)
  }
  if (isNonEmptyText(opts?.status)) {
    clauses.push('wiki_pages.status = ?')
    params.push(opts.status)
  }
  if (Predicate.isNotNullish(opts?.tags) && Array.isReadonlyArrayNonEmpty(opts.tags)) {
    clauses.push('EXISTS (SELECT 1 FROM json_each(wiki_pages.tags) WHERE value IN (SELECT value FROM json_each(?)))')
    params.push(JSON.stringify(opts.tags))
  }
  if (opts?.includeTemplates !== true) {
    clauses.push('wiki_pages.is_template = 0')
  }
  return runDynamicD1All<RawWikiSummaryRow>(db, 'listWikiPages', {
    params,
    sql: `SELECT ${WIKI_SUMMARY_COLUMNS}
    FROM wiki_pages
    WHERE ${clauses.join(' AND ')}
    ORDER BY wiki_pages.title ASC`,
  }).pipe(Effect.map((rows) => rows.map((row) => decodeWikiSummary(row))))
}

interface RawWikiTreeRow {
  id: string
  slug: string
  title: string
  parentId: string | null
  projectId: string | null
  type: string | null
}

export const listWikiTreeRows = function listWikiTreeRows(
  db: D1Database,
  workspaceId: string,
  opts?: WikiScopeOptions,
): Effect.Effect<
  {
    id: string
    slug: string
    title: string
    parentId: string | undefined
    projectId: string | undefined
    type: string | undefined
  }[],
  DataQueryError
> {
  const { clauses, params } = buildScopeWhere(workspaceId, opts)
  return runDynamicD1All<RawWikiTreeRow>(db, 'listWikiTreeRows', {
    params,
    sql: `SELECT
      wiki_pages.id,
      wiki_pages.slug,
      wiki_pages.title,
      wiki_pages.parent_id AS parentId,
      wiki_pages.project_id AS projectId,
      wiki_pages.type
    FROM wiki_pages
    WHERE ${clauses.join(' AND ')}
    ORDER BY wiki_pages.title ASC`,
  }).pipe(
    Effect.map((rows) =>
      rows.map(({ id, parentId, projectId, slug, title, type }) => ({
        id,
        parentId: parentId ?? undefined,
        projectId: projectId ?? undefined,
        slug,
        title,
        type: type ?? undefined,
      })),
    ),
  )
}

export const findWikiPage = function findWikiPage(
  db: D1Database,
  workspaceId: string,
  idOrSlug: string,
): Effect.Effect<WikiPageDetail | RedirectedWikiPage | undefined, DataQueryError> {
  const queries = d1Queries(db)
  return Effect.gen(function* () {
    const direct = yield* queries.run('findWikiPage', findWikiPageDirectSql, { idOrSlug, workspaceId })
    if (direct) {
      return decodeWikiDetail(direct)
    }
    const redirect = yield* queries.run('findWikiPage', findWikiRedirectSql, { oldSlug: idOrSlug, workspaceId })
    const redirected = redirect
      ? yield* queries.run('findWikiPage', findWikiPageByIdWithVersionSql, {
          pageId: redirect.pageId,
          workspaceId,
        })
      : undefined
    return redirected ? { ...decodeWikiDetail(redirected), version: redirected.version } : undefined
  })
}

interface RawWikiTemplateRow {
  id: string
  slug: string
  title: string
  project_id: string | null
  type: string | null
}

export const listWikiTemplates = function listWikiTemplates(
  db: D1Database,
  workspaceId: string,
  opts?: WikiScopeOptions,
): Effect.Effect<Pick<WikiPageSummary, 'id' | 'slug' | 'title' | 'project_id' | 'type'>[], DataQueryError> {
  const { clauses, params } = buildScopeWhere(workspaceId, opts)
  clauses.push('wiki_pages.is_template = 1')
  return runDynamicD1All<RawWikiTemplateRow>(db, 'listWikiTemplates', {
    params,
    sql: `SELECT
      wiki_pages.id,
      wiki_pages.slug,
      wiki_pages.title,
      wiki_pages.project_id,
      wiki_pages.type
    FROM wiki_pages
    WHERE ${clauses.join(' AND ')}
    ORDER BY wiki_pages.title ASC`,
  }).pipe(
    Effect.map((rows) =>
      rows.map(({ id, project_id, slug, title, type }) => ({
        id,
        project_id: project_id ?? undefined,
        slug,
        title,
        type: type ?? undefined,
      })),
    ),
  )
}

interface RawTrashedWikiRow {
  id: string
  slug: string
  title: string
  parent_id: string | null
  project_id: string | null
  deleted_at: number | null
}

export const listWikiTrash = function listWikiTrash(
  db: D1Database,
  workspaceId: string,
  opts: WikiPageOptions,
): Effect.Effect<TrashedWikiPage[], DataQueryError> {
  const { clauses, params } = buildScopeWhere(workspaceId, opts, true)
  params.push(opts.limit, opts.offset)
  return runDynamicD1All<RawTrashedWikiRow>(db, 'listWikiTrash', {
    params,
    sql: `SELECT
      wiki_pages.id,
      wiki_pages.slug,
      wiki_pages.title,
      wiki_pages.parent_id,
      wiki_pages.project_id,
      wiki_pages.deleted_at
    FROM wiki_pages
    WHERE ${clauses.join(' AND ')}
    ORDER BY wiki_pages.deleted_at DESC
    LIMIT ? OFFSET ?`,
  }).pipe(
    Effect.map((rows) =>
      rows.map(({ deleted_at, id, parent_id, project_id, slug, title }) => ({
        deleted_at: deleted_at ?? undefined,
        id,
        parent_id: parent_id ?? undefined,
        project_id: project_id ?? undefined,
        slug,
        title,
      })),
    ),
  )
}

interface RawStaleWikiRow {
  id: string
  slug: string
  title: string
  project_id: string | null
  status: string | null
  verified_at: number | null
  verified_by: string | null
  verify_interval: number | null
  updated_at: number
}

export const listStaleWikiPages = function listStaleWikiPages(
  db: D1Database,
  workspaceId: string,
  opts: WikiPageOptions & { now: number },
): Effect.Effect<StaleWikiPage[], DataQueryError> {
  const { clauses, params } = buildScopeWhere(workspaceId, opts)
  clauses.push(
    'wiki_pages.is_template = 0',
    `(wiki_pages.status IN ('stale', 'deprecated') OR (wiki_pages.verify_interval IS NOT NULL AND (wiki_pages.verified_at IS NULL OR (wiki_pages.verified_at + wiki_pages.verify_interval * 86400) <= ?)))`,
  )
  params.push(opts.now, opts.limit, opts.offset)
  return runDynamicD1All<RawStaleWikiRow>(db, 'listStaleWikiPages', {
    params,
    sql: `SELECT
      wiki_pages.id,
      wiki_pages.slug,
      wiki_pages.title,
      wiki_pages.project_id,
      wiki_pages.status,
      wiki_pages.verified_at,
      wiki_pages.verified_by,
      wiki_pages.verify_interval,
      wiki_pages.updated_at
    FROM wiki_pages
    WHERE ${clauses.join(' AND ')}
    ORDER BY wiki_pages.updated_at ASC
    LIMIT ? OFFSET ?`,
  }).pipe(
    Effect.map((rows) =>
      rows.map(({ id, project_id, slug, status, title, updated_at, verified_at, verified_by, verify_interval }) => ({
        id,
        project_id: project_id ?? undefined,
        slug,
        status: status ?? undefined,
        title,
        updated_at,
        verified_at: verified_at ?? undefined,
        verified_by: verified_by ?? undefined,
        verify_interval: verify_interval ?? undefined,
      })),
    ),
  )
}

interface WikiRevisionSummary {
  id: string
  title: string
  summary: string | undefined
  author_id: string
  author_name: string | undefined
  created_at: number
}

interface WikiRevisionDetail {
  id: string
  title: string
  summary: string | undefined
  author_id: string
  created_at: number
  content: string
}

export const listWikiRevisions = function listWikiRevisions(
  db: D1Database,
  workspaceId: string,
  pageId: string,
): Effect.Effect<WikiRevisionSummary[], DataQueryError> {
  return d1Queries(db)
    .run('listWikiRevisions', listWikiRevisionsSql, { pageId, workspaceId })
    .pipe(
      Effect.map((rows) =>
        rows.map(({ author_id, author_name, created_at, id, summary, title }) => ({
          author_id,
          author_name: author_name ?? undefined,
          created_at,
          id,
          summary: summary ?? undefined,
          title,
        })),
      ),
    )
}

export const getWikiRevision = function getWikiRevision(
  db: D1Database,
  workspaceId: string,
  revision: { pageId: string; id: string },
): Effect.Effect<WikiRevisionDetail | undefined, DataQueryError> {
  return d1Queries(db)
    .run('getWikiRevision', getWikiRevisionSql, { pageId: revision.pageId, revisionId: revision.id, workspaceId })
    .pipe(
      Effect.map((row) =>
        row
          ? {
              author_id: row.author_id,
              content: row.content,
              created_at: row.created_at,
              id: row.id,
              summary: row.summary ?? undefined,
              title: row.title,
            }
          : undefined,
      ),
    )
}

export const getLatestWikiRevisionId = function getLatestWikiRevisionId(
  db: D1Database,
  workspaceId: string,
  pageId: string,
): Effect.Effect<string | undefined, DataQueryError> {
  return d1Queries(db)
    .run('getLatestWikiRevisionId', getLatestWikiRevisionIdSql, { pageId, workspaceId })
    .pipe(Effect.map((row) => row?.id))
}

export const searchWiki = function searchWiki(
  db: D1Database,
  workspaceId: string,
  opts: WikiSearchOptions,
): Effect.Effect<WikiSearchResult[], DataQueryError> {
  if (!opts.ftsQuery) {
    return Effect.succeed([])
  }
  const clauses = [
    `SELECT p.id, p.slug, p.title, p.project_id, p.type, p.tags, p.status, p.verified_at, p.verified_by, p.owners, p.verify_interval,
     snippet(wiki_fts, -1, '**', '**', '…', 24) as excerpt, bm25(wiki_fts, 0, 0, 10.0, 1.0, 5.0) as rank
     FROM wiki_fts JOIN wiki_pages p ON p.id = wiki_fts.page_id
     WHERE wiki_fts MATCH ? AND wiki_fts.workspace_id = ? AND p.workspace_id = ? AND p.is_template = 0 AND p.deleted_at IS NULL`,
  ]
  const params: unknown[] = [opts.ftsQuery, workspaceId, workspaceId]
  appendWikiSearchFilters(clauses, params, opts)
  clauses.push(
    ` ORDER BY (CASE WHEN (p.status IN ('stale', 'deprecated') OR (p.verify_interval IS NOT NULL AND p.verified_at IS NOT NULL AND (p.verified_at + p.verify_interval * 86400) <= ?)) THEN 1 ELSE 0 END), bm25(wiki_fts, 0, 0, 10.0, 1.0, 5.0), p.id LIMIT ? OFFSET ?`,
  )
  params.push(opts.now, opts.limit, opts.offset)
  return runDynamicD1All<WikiSearchRow>(db, 'searchWiki', {
    params,
    sql: clauses.join(''),
  }).pipe(Effect.map((rows) => rows.map((row) => decodeWikiSearchRow(row))))
}

export const getWikiDraft = function getWikiDraft(
  db: D1Database,
  { pageId, userId, workspaceId }: { workspaceId: string; pageId: string; userId: string },
): Effect.Effect<WikiDraft | undefined, DataQueryError> {
  return d1Queries(db)
    .run('getWikiDraft', getWikiDraftSql, { pageId, userId, workspaceId })
    .pipe(
      Effect.map((row) =>
        row
          ? {
              baseRevisionId: row.baseRevisionId ?? undefined,
              content: row.content,
              title: row.title,
              updatedAt: row.updatedAt,
            }
          : undefined,
      ),
    )
}

export { buildUnifiedDiff } from './wiki-diff.ts'
