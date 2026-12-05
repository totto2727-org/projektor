import { inChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { foldWikiTitle } from './wiki-link-index.ts'

export {
  backfillWikiLinks,
  buildWikiLinksReindexStatements,
  foldWikiTitle,
  healTitleFolds,
  parseWikiLinkTargets,
  reindexWikiLinks,
} from './wiki-link-index.ts'
export type { BackfillWikiLinksCursor, BackfillWikiLinksResult } from './wiki-link-index.ts'
export { backlinksForResolvedPage, countBacklinkSources, listBrokenWikiLinks } from './wiki-backlinks.ts'
export type { BrokenWikiLink, WikiBacklink } from './wiki-backlinks.ts'

const FIRST_REPOINT_PAGE_BIND = 2

/*
 * Called from services/wiki.ts's deleteWikiPage so a deleted page's outgoing link rows
 * don't linger (ON DELETE CASCADE on source_page_id already guarantees this at the DB
 * level for D1 connections that enforce FKs, but PROJ-407 established that isn't
 * guaranteed for every connection — mirrors deleteWikiPageAttachments's rationale).
 */
export const deleteWikiLinksForPages = async function deleteWikiLinksForPages(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<void> {
  await inChunks(pageIds, async (chunk) => {
    const placeholders = chunk.map(() => '?').join(',')
    await ctx.db
      .prepare(`DELETE FROM wiki_links WHERE source_page_id IN (${placeholders}) AND workspace_id = ?`)
      .bind(...chunk, ctx.workspaceId)
      .run()
    return []
  })
}

/*
 * Called from services/wiki.ts's deleteWikiPage alongside deleteWikiLinksForPages —
 * the same app-level-mirrors-the-FK rationale (PROJ-407), but for the *incoming* side.
 * ON DELETE SET NULL on target_page_id already guarantees this at the DB level for
 * connections that enforce FKs; this is the defensive fallback for connections that
 * don't, so a deleted page's id never lingers as a dangling target_page_id (which
 * would make the link invisible to list_broken_wiki_links, since that only looks for
 * target_page_id IS NULL). Only nulls target_page_id — target_title is left untouched
 * so the link still shows up as broken with its original display text.
 */
export const clearIncomingLinkTargets = async function clearIncomingLinkTargets(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<void> {
  await inChunks(pageIds, async (chunk) => {
    const placeholders = chunk.map(() => '?').join(',')
    await ctx.db
      .prepare(
        `UPDATE wiki_links SET target_page_id = NULL WHERE target_page_id IN (${placeholders}) AND workspace_id = ?`,
      )
      .bind(...chunk, ctx.workspaceId)
      .run()
    return []
  })
}

/*
 * PROJ-814: builds (without executing) the set-based UPDATE that resolves OTHER pages'
 * unresolved links whose raw target text names this page by its (current) title or slug
 * — e.g. a page linked via [[Onboarding]] before "Onboarding" existed becomes resolved
 * the moment it's created, without the linking page being re-saved. Used on create,
 * rename and restore; meant to be folded into the same db.batch() as the page write where
 * the caller already builds one (create, rename) — restore executes it directly since it
 * isn't otherwise batched. Title matching is case-folded via foldWikiTitle (the ONE place
 * PROJ-818 will change); slug matching is exact, mirroring resolveSlugTargets.
 */
export const buildResolveIncomingLinksStatement = function buildResolveIncomingLinksStatement(
  ctx: ServiceCtx,
  page: Readonly<{ id: string; title: string; slug: string }>,
): D1PreparedStatement {
  /*
   * Each link matches the way it was written: [[Title]] links by folded title, URL links
   * by slug. Legacy rows (target_kind NULL, pre-0063) keep the old either-way match.
   * A link whose target is in the trash is claimable too (PROJ-814 review: trash no
   * longer clears links, so restore stays lossless).
   */
  return ctx.db
    .prepare(
      `UPDATE wiki_links SET target_page_id = ?1
			 WHERE workspace_id = ?2
			   AND (target_page_id IS NULL OR target_page_id IN (
			     SELECT id FROM wiki_pages WHERE workspace_id = ?2 AND deleted_at IS NOT NULL))
			   AND (
			     (target_kind = 'title' AND target_fold = ?3)
			     OR (target_kind = 'slug' AND target_text = ?4)
			     OR (target_kind IS NULL AND (target_fold = ?3 OR target_title = ?4))
			   )`,
    )
    .bind(page.id, ctx.workspaceId, foldWikiTitle(page.title), page.slug)
}

/*
 * The oldest live page in the workspace that a wiki_links row (the UPDATE's own row)
 * would resolve to — shared by rename and purge re-pointing so duplicates resolve the
 * same way resolveTitleTargets does (created_at, then id).
 */
const repointSubquery = function repointSubquery(workspaceParam: string): string {
  return `SELECT p.id FROM wiki_pages p
		WHERE p.workspace_id = ${workspaceParam} AND p.deleted_at IS NULL
		  AND (
		    (COALESCE(wiki_links.target_kind, 'title') = 'title' AND p.title_fold = wiki_links.target_fold)
		    OR (wiki_links.target_kind = 'slug' AND p.slug = wiki_links.target_text)
		  )
		ORDER BY p.created_at, p.id LIMIT 1`
}

/*
 * PROJ-814: on rename (title and/or slug), links that had resolved to this page BY ITS
 * OLD title/slug become unresolved again if their raw target text no longer matches the
 * NEW title/slug — e.g. a link's raw text is still "[[OldName]]"; once this page is no
 * longer named that, a different (or no) page should be able to claim that text. Disjoint
 * from buildResolveIncomingLinksStatement (that one only touches target_page_id IS NULL,
 * this one only touches target_page_id = page.id), so the two can run in either order in
 * the same batch.
 */
export const buildUnresolveStaleIncomingLinksStatement = function buildUnresolveStaleIncomingLinksStatement(
  ctx: ServiceCtx,
  page: Readonly<{ id: string; title: string; slug: string }>,
  old: Readonly<{ title: string; slug: string }>,
): D1PreparedStatement {
  /*
   * Only [[Title]] links move: a URL/slug link keeps pointing at the page through a
   * title change, and through a slug change too (the old slug becomes a redirect).
   * Legacy rows (target_kind NULL) are left alone, as before PROJ-814. A title link
   * that no longer matches is re-pointed to the oldest other live page with that
   * title, else unresolved.
   */
  return ctx.db
    .prepare(
      `UPDATE wiki_links SET target_page_id = (${repointSubquery('?1')})
			 WHERE workspace_id = ?1 AND target_page_id = ?2
			   AND target_kind = 'title' AND target_fold = ?3 AND target_fold <> ?4`,
    )
    .bind(ctx.workspaceId, page.id, foldWikiTitle(old.title), foldWikiTitle(page.title))
}

/**
 * PROJ-814: on purge, links that pointed at the purged pages are re-pointed to another
 * live page they still match (duplicate title, same slug re-used), else unresolved.
 * Run BEFORE the pages are deleted (their FK SET NULL would clear target_page_id first).
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string[]} pageIds The IDs of the pages about to be purged.
 */
export const repointIncomingLinks = async function repointIncomingLinks(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<void> {
  await inChunks(pageIds, async (chunk) => {
    const placeholders = chunk.map((_page, index) => `?${index + FIRST_REPOINT_PAGE_BIND}`).join(',')
    await ctx.db
      .prepare(
        `UPDATE wiki_links SET target_page_id = (${repointSubquery('?1')})
				 WHERE workspace_id = ?1 AND target_page_id IN (${placeholders})`,
      )
      .bind(ctx.workspaceId, ...chunk)
      .run()
    return []
  })
}
