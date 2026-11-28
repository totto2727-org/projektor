import { and, eq, inArray } from 'drizzle-orm'
import { Result, Effect, Array } from 'effect'
import { flattenError } from 'zod'

import {
  SaveWikiDraftInputSchema,
  VersionedWikiDraftInputSchema,
  WikiDraftRevisionInputSchema,
} from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { decodeWikiRevisionPrecondition } from '#contracts/wiki-revision.ts'
import type { WikiRevisionPrecondition } from '#contracts/wiki-revision.ts'
/*
 * PROJ-495 (R13): server-side per-user drafts, replacing the PROJ-227 localStorage
 * autosave so an in-progress edit survives a device switch.
 *
 * Page resolution lives in wiki-draft-target.ts. Wiki deletion uses the cleanup
 * command in this module, so the draft lookup stays independent of Wiki commands.
 */
import { drizzle, schema } from '#db'

import { ConflictError, ValidationError, validationIssues } from './errors.ts'
import { inChunks } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { requireAdvanced } from './wiki-draft-head.ts'
import { resolveDraftTarget } from './wiki-draft-target.ts'
import { wikiWriteUuid } from './wiki-page-write.ts'

export { readWikiDraftState } from './wiki-draft-head.ts'

type WikiDraft = Pick<typeof schema.wikiDrafts.$inferSelect, 'title' | 'content' | 'baseRevisionId' | 'updatedAt'>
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
  input: ReturnType<typeof VersionedWikiDraftInputSchema.parse>
}

type PublishedDraft = { ok: true; draftRevision: DraftRevision } | { ok: true; draftRevision: null }

/*
 * PROJ-495: returns null (not 404) when the caller has no draft for this page — "no
 * draft yet" is the expected common case, not an error.
 */
export const getWikiDraft = async function getWikiDraft(ctx: ServiceCtx, idOrSlug: string): Promise<WikiDraft | null> {
  const page = await resolveDraftTarget(ctx, idOrSlug)
  const orm = drizzle(ctx.db, { schema })
  const row = await orm
    .select(
      fieldsInOrder([
        ['title', schema.wikiDrafts.title],
        ['content', schema.wikiDrafts.content],
        ['baseRevisionId', schema.wikiDrafts.baseRevisionId],
        ['updatedAt', schema.wikiDrafts.updatedAt],
      ]),
    )
    .from(schema.wikiDrafts)
    .where(
      and(
        eq(schema.wikiDrafts.workspaceId, ctx.workspaceId),
        eq(schema.wikiDrafts.userId, ctx.userId),
        eq(schema.wikiDrafts.pageId, page.id),
      ),
    )
    .get()
  // oxlint-disable-next-line unicorn/no-null -- The public draft response is explicitly null when no draft exists.
  return row ?? null
}

interface DraftHeadAdvance {
  expected: WikiRevisionPrecondition
  revision: DraftRevision
}

const newDraftHeadAdvance = Effect.fn('newDraftHeadAdvance')(function* (
  expected: WikiRevisionPrecondition,
): Effect.fn.Return<DraftHeadAdvance, unknown> {
  return { expected, revision: yield* wikiWriteUuid }
})

const advanceHead = function advanceHead(
  ctx: ServiceCtx,
  pageId: string,
  { expected, revision }: DraftHeadAdvance,
): D1PreparedStatement {
  const key = [ctx.workspaceId, ctx.userId, pageId]
  if (expected.kind === 'unconditional') {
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

export const saveWikiDraft = Effect.fn('saveWikiDraft')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Effect.fn.Return<SavedDraft, unknown> {
  const parsed = SaveWikiDraftInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const page = yield* Effect.promise(async () => resolveDraftTarget(ctx, idOrSlug))
  const head = yield* newDraftHeadAdvance(decodeWikiRevisionPrecondition(parsed.data, 'expectedDraftRevision'))
  const { revision } = head
  const now = currentEpochSeconds()
  const statements = [
    advanceHead(ctx, page.id, head),
    ctx.db
      .prepare(`INSERT INTO wiki_drafts(id,workspace_id,user_id,page_id,title,content,base_revision_id,updated_at)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (
        SELECT 1 FROM wiki_draft_heads WHERE workspace_id = ? AND user_id = ? AND page_id = ? AND revision = ?
      ) ON CONFLICT(workspace_id,user_id,page_id) DO UPDATE SET
        title = excluded.title, content = excluded.content, base_revision_id = excluded.base_revision_id, updated_at = excluded.updated_at`)
      .bind(
        yield* wikiWriteUuid,
        ctx.workspaceId,
        ctx.userId,
        page.id,
        parsed.data.title,
        parsed.data.content,
        // oxlint-disable-next-line unicorn/no-null -- An omitted draft base is stored as SQL NULL.
        parsed.data.baseRevisionId ?? null,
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
  expected: WikiRevisionPrecondition,
): Effect.fn.Return<ChangedDraft, unknown> {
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

const DiscardDraftInput = WikiDraftRevisionInputSchema.optional()

const expectedDraftRevision = function expectedDraftRevision(input: unknown): WikiRevisionPrecondition {
  const parsed = DiscardDraftInput.safeParse(input)
  if (!parsed.success) {
    const { formErrors, fieldErrors } = flattenError(parsed.error)
    throw new ValidationError(validationIssues(formErrors, fieldErrors ?? {}))
  }
  return decodeWikiRevisionPrecondition(parsed.data ?? {}, 'expectedDraftRevision')
}

export const discardWikiDraft = Effect.fn('discardWikiDraft')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  input?: unknown,
): Effect.fn.Return<ChangedDraft, unknown> {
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
): Effect.fn.Return<ReservedDraft, unknown> {
  const parsed = VersionedWikiDraftInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const page = yield* Effect.promise(async () => resolveDraftTarget(ctx, idOrSlug))
  const head = yield* newDraftHeadAdvance(decodeWikiRevisionPrecondition(parsed.data, 'expectedDraftRevision'))
  const { revision } = head
  const result = yield* Effect.promise(async () => advanceHead(ctx, page.id, head).all())
  requireAdvanced(result, revision)
  return { pageId: page.id, revision, input: parsed.data }
}, Effect.uninterruptible)

export const finishWikiDraftPublish = Effect.fn('finishWikiDraftPublish')(function* (
  ctx: ServiceCtx,
  pageId: string,
  reservedRevision: string,
): Effect.fn.Return<PublishedDraft, unknown> {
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
  // oxlint-disable-next-line unicorn/no-null -- The published draft response requires an explicit null revision.
  return { ok: true, draftRevision: null }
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
