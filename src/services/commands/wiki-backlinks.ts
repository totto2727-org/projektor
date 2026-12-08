import { and, countDistinct, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm'
import { Array, Effect, Predicate, String, identity } from 'effect'
import { flattenError } from 'zod'

import { ListBrokenWikiLinksInputSchema } from '#contracts/inputs/wiki.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import { drizzle, schema } from '#db'

import {
  hasProjectAccess,
  isWorkspaceAdmin,
  visibleProjectOrWorkspacePredicate,
  visibleProjectPredicate,
} from './access.ts'
import { ValidationError } from './errors.ts'
import type { ServiceCtx } from './types.ts'
import { linkTargetSet } from './wiki-link-index.ts'

const NO_BACKLINK_SOURCES = 0
const MISSING_SNIPPET_MATCH = -1
const SNIPPET_START_OFFSET = 0

/*
 * PROJ-485: count of distinct pages that link to any page in `pageIds`, for delete
 * warnings ("N pages link here"). Must be read BEFORE the delete runs — target_page_id
 * is ON DELETE SET NULL, so the count would read as 0 afterwards.
 */
export const countBacklinkSources = async function countBacklinkSources(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<number> {
  if (Array.isArrayEmpty(pageIds)) {
    return NO_BACKLINK_SOURCES
  }
  const orm = drizzle(ctx.db, { schema })
  /*
   * PROJ-818: only count linking pages the caller can see — the count must not reveal
   * pages in projects hidden from them.
   */
  const visibleSource = visibleProjectOrWorkspacePredicate(ctx, schema.wikiPages.projectId)
  const targets = linkTargetSet(pageIds)
  const [row] = await orm
    .select({ sources: countDistinct(schema.wikiLinks.sourcePageId) })
    .from(schema.wikiLinks)
    .innerJoin(schema.wikiPages, eq(schema.wikiPages.id, schema.wikiLinks.sourcePageId))
    .where(
      and(
        eq(schema.wikiLinks.workspaceId, ctx.workspaceId),
        inArray(schema.wikiLinks.targetPageId, targets),
        notInArray(schema.wikiLinks.sourcePageId, targets),
        visibleSource,
      ),
    )
  return row.sources
}

/*
 * PROJ-485: best-effort citing context for a backlink — the raw text surrounding the
 * first occurrence of the link syntax in the source page's current content. Returns
 * undefined if the exact text cannot be located (e.g. content changed
 * since the link was indexed).
 */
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

// Resolves which of `rows` (all project-scoped) the caller has an effective grant on.
const visibleSourcePageIds = async function visibleSourcePageIds(
  ctx: ServiceCtx,
  rows: { pageId: string; projectId: string | null }[],
): Promise<string[]> {
  if (Array.isReadonlyArrayEmpty(rows)) {
    return []
  }
  const uniqueProjectIds = [
    ...new Set(rows.map((row) => row.projectId).filter((projectId) => Predicate.isNotNullish(projectId))),
  ]
  const accessByProject = new Map(
    await globalThis.Array.fromAsync(
      uniqueProjectIds,
      async (projectId) => [projectId, await hasProjectAccess(ctx, projectId)] as const,
    ),
  )
  return rows
    .filter((row) => Predicate.isNotNullish(row.projectId) && accessByProject.get(row.projectId) === true)
    .map((row) => row.pageId)
}

/**
 * Pages that link to an already-resolved+visibility-checked page, via target_page_id
 * (id-backed — a rename of the target never breaks this). Called by
 * services/wiki.ts#getWikiBacklinks after it resolves idOrSlug and checks the caller
 * can see the target page itself.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {Readonly<{id: string}>} page The target page after the caller's visibility check.
 * @returns {Promise<WikiBacklink[]>} The visible links from live pages to the target page.
 */
export const backlinksForResolvedPage = async function backlinksForResolvedPage(
  ctx: ServiceCtx,
  page: Readonly<{ id: string }>,
): Promise<WikiBacklink[]> {
  const orm = drizzle(ctx.db, { schema })
  const rows = await orm
    .select({
      linkId: schema.wikiLinks.id,
      targetTitle: schema.wikiLinks.targetTitle,
      pageId: schema.wikiPages.id,
      slug: schema.wikiPages.slug,
      title: schema.wikiPages.title,
      content: schema.wikiPages.content,
      projectId: schema.wikiPages.projectId,
    })
    .from(schema.wikiLinks)
    .innerJoin(schema.wikiPages, eq(schema.wikiPages.id, schema.wikiLinks.sourcePageId))
    .where(
      and(
        eq(schema.wikiLinks.workspaceId, ctx.workspaceId),
        eq(schema.wikiLinks.targetPageId, page.id),
        // PROJ-496: a trashed page's outgoing links don't count as backlinks anymore.
        isNull(schema.wikiPages.deletedAt),
      ),
    )

  /*
   * PROJ-311: a backlink from a project-scoped page the caller can't see shouldn't
   * leak that page's existence.
   */
  const visibleSourceIds = new Set(
    isWorkspaceAdmin(ctx.role)
      ? rows.map((row) => row.pageId)
      : await visibleSourcePageIds(
          ctx,
          rows.filter((row) => Predicate.isNotNullish(row.projectId)),
        ),
  )
  const visible = rows.filter((row) => Predicate.isNullish(row.projectId) || visibleSourceIds.has(row.pageId))

  return visible.map((row) => ({
    linkId: row.linkId,
    pageId: row.pageId,
    slug: row.slug,
    title: row.title,
    url: wikiPagePath(row.slug),
    snippet: extractSnippet(row.content, row.targetTitle),
  }))
}

export interface BrokenWikiLink {
  linkId: string
  sourcePageId: string
  sourceSlug: string
  sourceTitle: string
  targetTitle: string
}

/**
 * All unresolved (target_page_id null) wiki_links in the workspace, optionally scoped to a project.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} input The request containing an optional source project filter.
 * @returns {Effect.Effect<BrokenWikiLink[], unknown>} The visible links whose targets are missing, trashed or hidden.
 */
export const listBrokenWikiLinks = Effect.fn('listBrokenWikiLinks')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<BrokenWikiLink[], unknown> {
  const parsed = ListBrokenWikiLinksInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { projectId } = parsed.data

  const orm = drizzle(ctx.db, { schema })
  /*
   * PROJ-818: a link whose target lives in a project the caller can't see is reported
   * as broken, exactly as if no such page existed — otherwise "is this link broken?"
   * answers "does a page with this title exist in a project hidden from me?".
   * (Resolution itself is shared, stored data and stays visibility-agnostic; every read
   * of it is filtered for the caller instead: here, backlinks, backlink counts.)
   */
  const targetVisible = visibleProjectPredicate(ctx, sql`tp.project_id`)
  const targetHidden = targetVisible
    ? sql`EXISTS (SELECT 1 FROM wiki_pages tp WHERE tp.id = ${schema.wikiLinks.targetPageId}
				AND tp.project_id IS NOT NULL AND NOT ${targetVisible})`
    : sql`0`
  const conditions = [
    eq(schema.wikiLinks.workspaceId, ctx.workspaceId),
    /*
     * PROJ-496: a link is "broken" both when its target was hard-cleared (targetPageId
     * IS NULL, e.g. after purge) AND when its target still resolves to an id but that
     * page is now trashed — target_page_id isn't cleared until purge time anymore, so
     * without this second clause a link to a trashed-but-not-yet-purged page would
     * silently stop being reported as broken.
     */
    or(
      isNull(schema.wikiLinks.targetPageId),
      sql`EXISTS (SELECT 1 FROM wiki_pages tp WHERE tp.id = ${schema.wikiLinks.targetPageId}
				AND tp.deleted_at IS NOT NULL)`,
      targetHidden,
    ),
    /*
     * PROJ-496: a trashed source page's broken links aren't a maintenance concern
     * anymore — they'll be purged along with the page.
     */
    isNull(schema.wikiPages.deletedAt),
  ]
  if (Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)) {
    conditions.push(eq(schema.wikiPages.projectId, projectId))
  }

  /*
   * PROJ-311: same visibility filter as listWikiPages — hide project-scoped source
   * pages the caller isn't granted, workspace-level pages stay visible to everyone.
   */
  const visible = visibleProjectOrWorkspacePredicate(ctx, schema.wikiPages.projectId)
  if (visible) {
    conditions.push(visible)
  }

  const rows = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      orm
        .select({
          linkId: schema.wikiLinks.id,
          sourcePageId: schema.wikiPages.id,
          sourceSlug: schema.wikiPages.slug,
          sourceTitle: schema.wikiPages.title,
          targetTitle: schema.wikiLinks.targetTitle,
          targetText: schema.wikiLinks.targetText,
          hidden: sql<number>`${targetHidden}`,
        })
        .from(schema.wikiLinks)
        .innerJoin(schema.wikiPages, eq(schema.wikiPages.id, schema.wikiLinks.sourcePageId))
        .where(and(...conditions)),
  })

  // For a hidden target, show the link as written, never the hidden page's own title
  // (a slug link's target_title is the resolved page's title).
  return rows.map(({ targetText, hidden, ...columns }) =>
    Object.assign(columns, {
      /*
       * A legacy resolved row has no target_text, and its target_title may be the hidden
       * page's own title — show nothing rather than leak it.
       */
      targetTitle: hidden ? (targetText ?? '') : columns.targetTitle,
    }),
  )
})
