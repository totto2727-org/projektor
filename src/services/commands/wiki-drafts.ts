import { and, eq, inArray } from 'drizzle-orm'
import { Array, Effect, Predicate, Result, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeStrictEffectWith, decodeStrictWith } from '#contracts/inputs/common.ts'
import {
  SaveWikiDraftInputSchema,
  VersionedWikiDraftInputSchema,
  WikiDraftRevisionInputSchema,
} from '#contracts/inputs/wiki.ts'
import type { PageRevision } from '#contracts/inputs/wiki.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
/*
 * PROJ-495 (R13): server-side per-user drafts, replacing the PROJ-227 localStorage
 * autosave so an in-progress edit survives a device switch.
 *
 * Page resolution lives in wiki-draft-target.ts. Wiki deletion uses the cleanup
 * command in this module, so the draft lookup stays independent of Wiki commands.
 */
import { drizzle, schema } from '#db'
import { getWikiDraft as getStoredWikiDraft } from '#services/wiki.ts'
import type { WikiDraft } from '#services/wiki.ts'

import { ConflictError } from './errors.ts'
import { inChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { requireAdvanced } from './wiki-draft-head.ts'
import { resolveDraftTarget } from './wiki-draft-target.ts'
import { wikiWriteUuid } from './wiki-page-write.ts'

export { readWikiDraftState } from './wiki-draft-head.ts'

type DraftRevision = string

interface ChangedDraft {
  ok: true
  revision: DraftRevision
}

interface SavedDraft extends ChangedDraft {
  pageId: string
  updatedAt: number
}

interface ReservedDraft {
  pageId: string
  revision: DraftRevision
  input: typeof VersionedWikiDraftInputSchema.Type
}

interface PublishedDraft {
  ok: true
  draftRevision?: DraftRevision
}
type DraftLookup = { kind: 'found'; draft: WikiDraft } | { kind: 'missing' }

export const getWikiDraft = Effect.fn('getWikiDraft')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
): Effect.fn.Return<DraftLookup, unknown> {
  const page = yield* Effect.promise(async () => resolveDraftTarget(ctx, idOrSlug))
  const draft = yield* getStoredWikiDraft(ctx.db, { workspaceId: ctx.workspaceId, pageId: page.id, userId: ctx.userId })
  return draft ? { kind: 'found', draft } : { kind: 'missing' }
})

interface DraftHeadAdvance {
  expected: PageRevision | undefined
  revision: DraftRevision
}

const newDraftHeadAdvance = Effect.fn('newDraftHeadAdvance')(function* (
  expected: PageRevision | undefined,
): Effect.fn.Return<DraftHeadAdvance, unknown, SecureRandom.SecureRandom> {
  return { expected, revision: yield* wikiWriteUuid }
})

const advanceHead = function advanceHead(
  ctx: ServiceCtx,
  pageId: string,
  { expected, revision }: DraftHeadAdvance,
): D1PreparedStatement {
  const key = [ctx.workspaceId, ctx.userId, pageId]
  if (Predicate.isNullish(expected)) {
    /*
     * Existing REST/MCP callers remain last-write-wins, but invalidate any older
     * versioned browser request rather than bypassing the head.
     */
    return ctx.db
      .prepare(`INSERT INTO wiki_draft_heads(workspace_id,user_id,page_id,revision) VALUES (?,?,?,?)
      ON CONFLICT(workspace_id,user_id,page_id) DO UPDATE SET revision = excluded.revision RETURNING revision`)
      .bind(...key, revision)
  }
  if (expected.kind === 'no-revision') {
    return ctx.db
      .prepare(`INSERT INTO wiki_draft_heads(workspace_id,user_id,page_id,revision) VALUES (?,?,?,?)
      ON CONFLICT(workspace_id,user_id,page_id) DO NOTHING RETURNING revision`)
      .bind(...key, revision)
  }
  return ctx.db
    .prepare(`UPDATE wiki_draft_heads SET revision = ?
    WHERE workspace_id = ? AND user_id = ? AND page_id = ? AND revision = ? RETURNING revision`)
    .bind(revision, ...key, expected.revisionId)
}

const decodeSaveWikiDraft = Schema.decodeUnknownResult(SaveWikiDraftInputSchema, { onExcessProperty: 'error' })
const decodeVersionedWikiDraft = Schema.decodeUnknownResult(VersionedWikiDraftInputSchema, {
  onExcessProperty: 'error',
})

export const saveWikiDraft = Effect.fn('saveWikiDraft')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Effect.fn.Return<SavedDraft, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeStrictEffectWith(decodeSaveWikiDraft, input)
  const page = yield* Effect.promise(async () => resolveDraftTarget(ctx, idOrSlug))
  const head = yield* newDraftHeadAdvance(data.draftPrecondition)
  const { revision } = head
  const now = currentEpochSeconds()
  const { baseRevisionId } = data
  const baseRevisionParam = Predicate.isNullish(baseRevisionId) ? [] : [baseRevisionId]
  const statements = [
    advanceHead(ctx, page.id, head),
    ctx.db
      .prepare(`INSERT INTO wiki_drafts(id,workspace_id,user_id,page_id,title,content,base_revision_id,updated_at)
      SELECT ?,?,?,?,?,?,${baseRevisionParam.length ? '?' : 'NULL'},? WHERE EXISTS (
        SELECT 1 FROM wiki_draft_heads WHERE workspace_id = ? AND user_id = ? AND page_id = ? AND revision = ?
      ) ON CONFLICT(workspace_id,user_id,page_id) DO UPDATE SET
        title = excluded.title, content = excluded.content, base_revision_id = excluded.base_revision_id, updated_at = excluded.updated_at`)
      .bind(
        yield* wikiWriteUuid,
        ctx.workspaceId,
        ctx.userId,
        page.id,
        data.title,
        data.content,
        ...baseRevisionParam,
        now,
        ctx.workspaceId,
        ctx.userId,
        page.id,
        revision,
      ),
  ]
  const results = yield* Effect.promise(async () => ctx.db.batch(statements))
  requireAdvanced(results[0], revision)
  return { ok: true as const, pageId: page.id, updatedAt: now, revision }
}, Effect.uninterruptible)

const discardResolvedDraft = Effect.fn('discardResolvedDraft')(function* (
  ctx: ServiceCtx,
  pageId: string,
  expected: PageRevision | undefined,
): Effect.fn.Return<ChangedDraft, unknown, SecureRandom.SecureRandom> {
  const head = yield* newDraftHeadAdvance(expected)
  const { revision } = head
  const results = yield* Effect.promise(async () =>
    ctx.db.batch([
      advanceHead(ctx, pageId, head),
      ctx.db
        .prepare(`DELETE FROM wiki_drafts WHERE workspace_id = ? AND user_id = ? AND page_id = ? AND EXISTS (
      SELECT 1 FROM wiki_draft_heads WHERE workspace_id = ? AND user_id = ? AND page_id = ? AND revision = ?
    )`)
        .bind(ctx.workspaceId, ctx.userId, pageId, ctx.workspaceId, ctx.userId, pageId, revision),
    ]),
  )
  requireAdvanced(results[0], revision)
  return { ok: true as const, revision }
})

const DiscardDraftInput = Schema.UndefinedOr(WikiDraftRevisionInputSchema)
const decodeDiscardDraft = Schema.decodeUnknownResult(DiscardDraftInput, { onExcessProperty: 'error' })

const expectedDraftRevision = function expectedDraftRevision(input: unknown): PageRevision | undefined {
  return decodeStrictWith(decodeDiscardDraft, input)?.draftPrecondition
}

export const discardWikiDraft = Effect.fn('discardWikiDraft')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  input?: unknown,
): Effect.fn.Return<ChangedDraft, unknown, SecureRandom.SecureRandom> {
  const expected = expectedDraftRevision(input)
  const page = yield* Effect.promise(async () => resolveDraftTarget(ctx, idOrSlug))
  return yield* discardResolvedDraft(ctx, page.id, expected)
}, Effect.uninterruptible)

/*
 * Publication invalidates older writers first, without deleting recoverable text
 * if the page update fails. A newly accepted draft must survive its later cleanup.
 */
export const beginWikiDraftPublish = Effect.fn('beginWikiDraftPublish')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Effect.fn.Return<ReservedDraft, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeStrictEffectWith(decodeVersionedWikiDraft, input)
  const page = yield* Effect.promise(async () => resolveDraftTarget(ctx, idOrSlug))
  const head = yield* newDraftHeadAdvance(data.draftPrecondition)
  const { revision } = head
  const result = yield* Effect.promise(async () => advanceHead(ctx, page.id, head).all())
  requireAdvanced(result, revision)
  return { pageId: page.id, revision, input: data }
}, Effect.uninterruptible)

export const finishWikiDraftPublish = Effect.fn('finishWikiDraftPublish')(function* (
  ctx: ServiceCtx,
  pageId: string,
  reservedRevision: string,
): Effect.fn.Return<PublishedDraft, unknown, SecureRandom.SecureRandom> {
  const page = yield* Effect.promise(async () => resolveDraftTarget(ctx, pageId))
  const result = yield* Effect.result(
    discardResolvedDraft(ctx, page.id, { kind: 'matches', revisionId: reservedRevision }).pipe(
      Effect.catchDefect(Effect.fail),
    ),
  )
  if (Result.isSuccess(result)) {
    return { ok: true, draftRevision: result.success.revision }
  }
  if (!(result.failure instanceof ConflictError)) {
    return yield* Effect.fail(result.failure)
  }
  // Another editor advanced the head after publication. Preserve that editor's draft.
  return { ok: true }
}, Effect.uninterruptible)

/*
 * PROJ-495: app-level mirror of wiki_drafts.page_id's ON DELETE CASCADE, called from
 * services/wiki.ts#purgeExpiredWikiPages (PROJ-496: draft cleanup moved from delete
 * time to purge time) — same belt-and-braces precedent as
 * wiki-watchers.ts#deleteWikiWatchersForPages (PROJ-407: D1 doesn't guarantee FK
 * enforcement on every connection).
 */
export const deleteWikiDraftsForPages = async function deleteWikiDraftsForPages(
  ctx: ServiceCtx,
  pageIds: string[],
): Promise<void> {
  if (Array.isArrayEmpty(pageIds)) {
    return
  }
  const orm = drizzle(ctx.db, { schema })
  await inChunks(pageIds, async (chunk) => {
    await orm
      .delete(schema.wikiDrafts)
      .where(and(eq(schema.wikiDrafts.workspaceId, ctx.workspaceId), inArray(schema.wikiDrafts.pageId, chunk)))
    await orm
      .delete(schema.wikiDraftHeads)
      .where(and(eq(schema.wikiDraftHeads.workspaceId, ctx.workspaceId), inArray(schema.wikiDraftHeads.pageId, chunk)))
    return []
  })
}
