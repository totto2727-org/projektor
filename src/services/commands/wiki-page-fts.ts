import { Effect } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import type { ServiceCtx } from './types.ts'
import { newSearchRowid } from './wiki-page-search-rowid.ts'

interface WikiSearchDocument {
  title: string
  content: string
  tags: string[]
}

/*
 * PROJ-816: wiki_fts rows are keyed by the page's search_rowid, so both the insert and
 * the delete below are rowid lookups instead of a scan over the UNINDEXED page_id column.
 */
const FTS_ROWID_OF_PAGE = '(SELECT search_rowid FROM wiki_pages WHERE id = ? AND workspace_id = ?)'

/*
 * PROJ-486/PROJ-511: builds (without executing) the INSERT that mirrors a page into
 * wiki_fts. tags is passed in explicitly rather than re-read from the DB — callers
 * already know the post-write title/content/tags before any statement runs, since that's
 * what lets these statements sit alongside the content write in one atomic batch.
 */
export const buildFtsInsertStatements = Effect.fn('buildFtsInsertStatements')(function* (
  ctx: ServiceCtx,
  id: string,
  { title, content, tags }: WikiSearchDocument,
): Effect.fn.Return<D1PreparedStatement[], never, SecureRandom.SecureRandom> {
  const searchRowid = yield* newSearchRowid()
  /*
   * PROJ-488: tags is space-joined — wiki_fts's default unicode61 tokenizer splits on
   * non-alphanumeric, so a comma join would tokenize identically, but space matches how
   * title/content are naturally tokenized.
   */
  return [
    // A page written outside this module (or before 0065) may have no search_rowid yet.
    ctx.db
      .prepare('UPDATE wiki_pages SET search_rowid = ? WHERE id = ? AND workspace_id = ? AND search_rowid IS NULL')
      .bind(searchRowid, id, ctx.workspaceId),
    ctx.db
      .prepare(
        `INSERT INTO wiki_fts (rowid, page_id, workspace_id, title, content, tags)
				 VALUES (${FTS_ROWID_OF_PAGE}, ?, ?, ?, ?, ?)`,
      )
      .bind(id, ctx.workspaceId, id, ctx.workspaceId, title, content, tags.join(' ')),
  ]
})

/*
 * PROJ-486/PROJ-511: mirrors issues.ts's reindexIssueFts — delete-then-reinsert the
 * wiki_fts mirror row after a title/content edit, as a pair of statements meant to run in
 * the same db.batch() as the page's content write (services/wiki.ts#updateWikiPage/
 * createWikiPage/patchWikiPage), not sequentially afterward.
 */
export const buildFtsReindexStatements = Effect.fn('buildFtsReindexStatements')(function* (
  ctx: ServiceCtx,
  id: string,
  document: WikiSearchDocument,
): Effect.fn.Return<D1PreparedStatement[], never, SecureRandom.SecureRandom> {
  return [
    ctx.db.prepare(`DELETE FROM wiki_fts WHERE rowid = ${FTS_ROWID_OF_PAGE}`).bind(id, ctx.workspaceId),
    ...(yield* buildFtsInsertStatements(ctx, id, document)),
  ]
})
