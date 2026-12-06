import { eq } from 'drizzle-orm'
import { Result, Effect, Number } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import { PatchWikiPageInputSchema } from '#contracts/inputs/wiki.ts'
import type { PatchWikiPageInput } from '#contracts/inputs/wiki.ts'
import { hasSingleItem } from '#contracts/item-count.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import { drizzle, schema } from '#db'
import * as wikiData from '#services/wiki.ts'

import { recordActivity } from './activity.ts'
import { ConflictError, ValidationError } from './errors.ts'
import { prepareQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { parseWikiFrontmatter, setWikiFrontmatterFields } from './wiki-frontmatter.ts'
import { buildWikiLinksReindexStatements } from './wiki-links.ts'
import { buildFtsReindexStatements } from './wiki-page-fts.ts'
import { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import { requireWikiWrite } from './wiki-page-validation.ts'
import {
  assertRevisionBelongsToPage,
  batchGuarded,
  buildWikiPageUpdateDiff,
  buildWikiPageUpdateSet,
  buildWikiRevisionStatement,
  getLatestRevisionId,
  resolveBaseContent,
  staleConflict,
  StaleWikiWriteError,
} from './wiki-page-write.ts'
import {
  applySectionOp,
  appendToPageEnd,
  extractSectionText,
  findSections,
  findUniqueSectionOrThrow,
  parseHeadingSections,
} from './wiki-section-markdown.ts'
import { notifyWikiWatchers } from './wiki-watchers.ts'

const { buildUnifiedDiff } = wikiData

const resolveSectionPatchContent = async function resolveSectionPatchContent(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: Extract<PatchWikiPageInput, { op: 'append_to_section' | 'replace_section' | 'insert_after_heading' }>,
): Promise<string> {
  const currentSections = parseHeadingSections(page.content)
  const currentSection = findUniqueSectionOrThrow(currentSections, data.heading)
  const currentRevisionId = await getLatestRevisionId(ctx.db, page.id)
  const baseRevisionId = data.baseRevision.kind === 'matches' ? data.baseRevision.revisionId : undefined
  if (currentRevisionId !== baseRevisionId) {
    const baseContent = await resolveBaseContent(ctx.db, page, baseRevisionId)
    /*
     * A heading that was absent — or ambiguous — at base but resolves uniquely now means
     * the section itself changed shape underneath the caller, so the empty base text
     * below (correctly) trips the conflict check.
     */
    const baseMatches = findSections(parseHeadingSections(baseContent), data.heading)
    const baseSectionText = hasSingleItem(baseMatches) ? extractSectionText(baseContent, baseMatches[0]) : ''
    const currentSectionText = extractSectionText(page.content, currentSection)
    if (baseSectionText !== currentSectionText) {
      throw new ConflictError(`Section '${data.heading}' has been modified since the base revision; rebase and retry`, {
        currentRevisionId,
        diff: buildUnifiedDiff(baseSectionText, currentSectionText),
      })
    }
  }
  return applySectionOp(page.content, currentSection, data)
}

const resolvePatchContent = async function resolvePatchContent(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: PatchWikiPageInput,
): Promise<string> {
  const currentContent = page.content
  if (data.op === 'append_to_page' || data.op === 'set_frontmatter') {
    const baseRevisionId = data.baseRevision.kind === 'matches' ? data.baseRevision.revisionId : undefined
    await assertRevisionBelongsToPage(ctx.db, page.id, baseRevisionId)
    return data.op === 'append_to_page'
      ? appendToPageEnd(currentContent, data.text)
      : setWikiFrontmatterFields(currentContent, data)
  }
  return resolveSectionPatchContent(ctx, page, data)
}

/*
 * PROJ-810: append and set_frontmatter are recomputed from whatever the page holds
 * now, so when a concurrent write wins the guard they simply re-read and re-apply
 * (bounded). Section edits carry a caller-visible base, so they return the 409.
 */
const LAST_PATCH_ATTEMPT = 1
const PATCH_RETRIES = 3

const patchWikiPageOnce = Effect.fn('patchWikiPageOnce')(function* (
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: PatchWikiPageInput,
): Effect.fn.Return<{ ok: boolean; url: string }, unknown, SecureRandom.SecureRandom> {
  yield* Effect.promise(async () => requireWikiWrite(ctx, page.projectId))
  const newContent = yield* Effect.promise(async () => resolvePatchContent(ctx, page, data))

  const now = currentEpochSeconds()
  const orm = drizzle(ctx.db, { schema })
  /*
   * PROJ-490: parse+validate frontmatter up front, same as updateWikiPage, so
   * invalid frontmatter (which a patch op cannot introduce on its own since it only
   * edits section bodies, but a malformed source page could already carry) throws
   * before the revision insert below — never a partial write.
   */
  const meta = parseWikiFrontmatter(newContent)

  /*
   * PROJ-511: same atomic-batch shape as updateWikiPage — content write, revision
   * snapshot, FTS mirror, and wiki_links reindex all in one ctx.db.batch() call.
   */
  const revisionStatement = yield* buildWikiRevisionStatement(ctx, orm, { now, page, readSummary: () => data.summary })

  const setData = buildWikiPageUpdateSet(now, ctx.userId, { content: newContent, meta })
  const updateStatement = prepareQuery(
    ctx.db,
    orm.update(schema.wikiPages).set(setData).where(eq(schema.wikiPages.id, page.id)).toSQL(),
  )

  const ftsStatements = buildFtsReindexStatements(ctx, page.id, {
    title: page.title,
    content: newContent,
    tags: meta.tags,
  })
  const linkStatements = yield* Effect.promise(async () =>
    buildWikiLinksReindexStatements(ctx, orm, { id: page.id, content: newContent }),
  )

  yield* Effect.promise(async () =>
    batchGuarded(ctx, page, [revisionStatement, updateStatement, ...ftsStatements, ...linkStatements]),
  )

  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      entityType: 'wiki_page',
      entityId: page.id,
      action: 'updated',
      diff: buildWikiPageUpdateDiff({ content: newContent }),
    }),
  )

  /*
   * PROJ-493 (R11): meta is always reparsed from newContent above (patches only touch
   * section bodies, so template status can't itself change here, but the check stays
   * consistent with the other write paths).
   */
  if (!meta.isTemplate) {
    yield* Effect.promise(async () =>
      notifyWikiWatchers(ctx, {
        pageId: page.id,
        parentId: page.parentId,
        slug: page.slug,
        title: page.title,
        action: 'updated',
      }),
    )
  }

  return { ok: true, url: wikiPagePath(page.slug) }
})

export const patchWikiPage = Effect.fn('patchWikiPage')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean; url: string }, unknown, SecureRandom.SecureRandom> {
  const parsed = PatchWikiPageInputSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { data } = parsed
  const retryable = data.op === 'append_to_page' || data.op === 'set_frontmatter'

  const applyPatch = Effect.fn('applyPatch')(function* (
    remaining: number,
  ): Effect.fn.Return<{ ok: boolean; url: string }, unknown, SecureRandom.SecureRandom> {
    const page = yield* Effect.promise(async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId))
    const outcome = yield* Effect.result(patchWikiPageOnce(ctx, page, data).pipe(Effect.catchDefect(Effect.fail)))
    if (Result.isSuccess(outcome)) {
      return outcome.success
    }
    if (!(outcome.failure instanceof StaleWikiWriteError)) {
      return yield* Effect.fail(outcome.failure)
    }
    if (!retryable || remaining === LAST_PATCH_ATTEMPT) {
      return yield* Effect.fail(staleConflict(yield* Effect.promise(async () => getLatestRevisionId(ctx.db, page.id))))
    }
    return yield* applyPatch(Number.decrement(remaining))
  })
  return yield* applyPatch(PATCH_RETRIES)
}, Effect.uninterruptible)
