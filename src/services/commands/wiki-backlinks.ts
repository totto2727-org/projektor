import { Array, Effect, Predicate, Schema, String } from 'effect'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { ListBrokenWikiLinksInputSchema } from '#contracts/inputs/wiki.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import { runDynamicD1All } from '#db/reylo.ts'

import {
  hasProjectAccess,
  isWorkspaceAdmin,
  visibleProjectOrWorkspacePredicate,
  visibleProjectPredicate,
} from './access.ts'
import listBacklinksForPageSql from './sql/list-backlinks-for-page.sql'
import type { ServiceCtx } from './types.ts'

const NO_BACKLINK_SOURCES = 0
const MISSING_SNIPPET_MATCH = -1
const SNIPPET_START_OFFSET = 0

export const countBacklinkSources = async function countBacklinkSources(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<number> {
  if (Array.isArrayEmpty(pageIds)) {
    return NO_BACKLINK_SOURCES
  }
  const visibleSource = visibleProjectOrWorkspacePredicate(ctx, 'wiki_pages.project_id')
  const targetsJson = JSON.stringify(pageIds)
  const clauses = [
    'wiki_links.workspace_id = ?',
    'wiki_links.target_page_id IN (SELECT value FROM json_each(?))',
    'wiki_links.source_page_id NOT IN (SELECT value FROM json_each(?))',
  ]
  const params: unknown[] = [ctx.workspaceId, targetsJson, targetsJson]
  if (visibleSource) {
    clauses.push(`(${visibleSource.sql})`)
    params.push(...visibleSource.params)
  }
  const row = await ctx.db
    .prepare(
      `SELECT COUNT(DISTINCT wiki_links.source_page_id) AS sources
      FROM wiki_links
      INNER JOIN wiki_pages ON wiki_pages.id = wiki_links.source_page_id
      WHERE ${clauses.join(' AND ')}`,
    )
    .bind(...params)
    .first<{ sources: number }>()
  return row?.sources ?? NO_BACKLINK_SOURCES
}

const extractSnippet = function extractSnippet(content: string, targetTitle: string): string | undefined {
  const marker = `[[${targetTitle.toLowerCase()}`
  const idx = content.toLowerCase().indexOf(marker)
  if (idx === MISSING_SNIPPET_MATCH) {
    return undefined
  }
  const SNIPPET_RADIUS = 60
  const start = Math.max(SNIPPET_START_OFFSET, idx - SNIPPET_RADIUS)
  const end = Math.min(content.length, idx + marker.length + SNIPPET_RADIUS)
  const text = content.slice(start, end).replaceAll(/\s+/gu, ' ').trim()
  return `${start > SNIPPET_START_OFFSET ? '…' : ''}${text}${end < content.length ? '…' : ''}`
}

export interface WikiBacklink {
  linkId: string
  pageId: string
  slug: string
  title: string
  url: string
  snippet?: string
}

const visibleSourcePageIds = Effect.fn('visibleSourcePageIds')(function* (
  ctx: ServiceCtx,
  rows: { pageId: string; projectId: string | null }[],
): Effect.fn.Return<string[]> {
  if (Array.isReadonlyArrayEmpty(rows)) {
    return []
  }
  const uniqueProjectIds = [
    ...new Set(rows.map((row) => row.projectId).filter((projectId) => Predicate.isNotNullish(projectId))),
  ]
  const accessPairs = yield* Effect.forEach(uniqueProjectIds, (projectId) =>
    Effect.map(hasProjectAccess(ctx, projectId), (visible) => [projectId, visible] as const),
  )
  const accessByProject = new Map(accessPairs)
  return rows
    .filter((row) => Predicate.isNotNullish(row.projectId) && accessByProject.get(row.projectId) === true)
    .map((row) => row.pageId)
})

export const backlinksForResolvedPage = Effect.fn('backlinksForResolvedPage')(function* (
  ctx: ServiceCtx,
  page: Readonly<{ id: string }>,
): Effect.fn.Return<WikiBacklink[]> {
  const rows = yield* Effect.promise(async () =>
    listBacklinksForPageSql.run(ctx.db, { pageId: page.id, workspaceId: ctx.workspaceId }),
  )

  const visibleSourceIds = new Set(
    isWorkspaceAdmin(ctx.role)
      ? rows.map((row) => row.pageId)
      : yield* visibleSourcePageIds(
          ctx,
          rows.filter((row) => Predicate.isNotNullish(row.projectId)),
        ),
  )
  const visible = rows.filter((row) => Predicate.isNullish(row.projectId) || visibleSourceIds.has(row.pageId))

  return visible.map((row) => ({
    linkId: row.linkId,
    pageId: row.pageId,
    slug: row.slug,
    snippet: extractSnippet(row.content, row.targetTitle),
    title: row.title,
    url: wikiPagePath(row.slug),
  }))
})

export interface BrokenWikiLink {
  linkId: string
  sourcePageId: string
  sourceSlug: string
  sourceTitle: string
  targetTitle: string
}

interface BrokenWikiLinkRow extends BrokenWikiLink {
  targetText: string | null
  hidden: number
}

const decodeListBrokenWikiLinks = Schema.decodeUnknownResult(ListBrokenWikiLinksInputSchema)

export const listBrokenWikiLinks = Effect.fn('listBrokenWikiLinks')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<BrokenWikiLink[], unknown> {
  const { projectId } = yield* decodeEffectWith(decodeListBrokenWikiLinks, input)

  const targetVisible = visibleProjectPredicate(ctx, 'tp.project_id')
  const targetHiddenSql = targetVisible
    ? `EXISTS (SELECT 1 FROM wiki_pages tp WHERE tp.id = wiki_links.target_page_id AND tp.project_id IS NOT NULL AND NOT (${targetVisible.sql}))`
    : '0'
  const targetHiddenParams = targetVisible ? targetVisible.params : []

  const selectParams: unknown[] = [...targetHiddenParams]
  const clauses = [
    'wiki_links.workspace_id = ?',
    `(wiki_links.target_page_id IS NULL OR EXISTS (SELECT 1 FROM wiki_pages tp WHERE tp.id = wiki_links.target_page_id AND tp.deleted_at IS NOT NULL) OR ${targetHiddenSql})`,
    'wiki_pages.deleted_at IS NULL',
  ]
  const whereParams: unknown[] = [ctx.workspaceId, ...targetHiddenParams]

  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)) {
    clauses.push('wiki_pages.project_id = ?')
    whereParams.push(projectId)
  }

  const visible = visibleProjectOrWorkspacePredicate(ctx, 'wiki_pages.project_id')
  if (visible) {
    clauses.push(`(${visible.sql})`)
    whereParams.push(...visible.params)
  }

  const rows = yield* runDynamicD1All<BrokenWikiLinkRow>(ctx.db, 'listBrokenWikiLinks', {
    params: [...selectParams, ...whereParams],
    sql: `SELECT
      wiki_links.id AS linkId,
      wiki_pages.id AS sourcePageId,
      wiki_pages.slug AS sourceSlug,
      wiki_pages.title AS sourceTitle,
      wiki_links.target_title AS targetTitle,
      wiki_links.target_text AS targetText,
      ${targetHiddenSql} AS hidden
    FROM wiki_links
    INNER JOIN wiki_pages ON wiki_pages.id = wiki_links.source_page_id
    WHERE ${clauses.join(' AND ')}`,
  })

  return rows.map(({ hidden, targetText, ...columns }) =>
    Object.assign(columns, {
      targetTitle: hidden ? (targetText ?? '') : columns.targetTitle,
    }),
  )
})
