import { Effect, Number, Result, Schema, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { PatchWikiPageInputSchema } from '#contracts/inputs/wiki.ts'
import type { PatchWikiPageInput } from '#contracts/inputs/wiki.ts'
import { hasSingleItem } from '#contracts/item-count.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import * as wikiData from '#services/wiki.ts'

import { recordActivity } from './activity.ts'
import { ConflictError } from './errors.ts'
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
  buildWikiPageUpdateStatement,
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

const LAST_PATCH_ATTEMPT = 1
const PATCH_RETRIES = 3

const patchWikiPageOnce = Effect.fn('patchWikiPageOnce')(function* (
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: PatchWikiPageInput,
): Effect.fn.Return<{ ok: boolean; url: string }, unknown, SecureRandom.SecureRandom> {
  yield* Effect.tryPromise({ catch: identity, try: async () => requireWikiWrite(ctx, page.projectId) })
  const newContent = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolvePatchContent(ctx, page, data),
  })

  const now = currentEpochSeconds()
  const meta = parseWikiFrontmatter(newContent)

  const revisionStatement = yield* buildWikiRevisionStatement(ctx, { now, page, readSummary: () => data.summary })
  const updateStatement = buildWikiPageUpdateStatement(ctx.db, page.id, {
    content: newContent,
    meta,
    now,
    updatedById: ctx.userId,
  })
  const ftsStatements = buildFtsReindexStatements(ctx, page.id, {
    title: page.title,
    content: newContent,
    tags: meta.tags,
  })
  const linkStatements = yield* Effect.promise(async () =>
    buildWikiLinksReindexStatements(ctx, { id: page.id, content: newContent }),
  )

  yield* Effect.tryPromise({
    catch: identity,
    try: async () => batchGuarded(ctx, page, [revisionStatement, updateStatement, ...ftsStatements, ...linkStatements]),
  })

  yield* Effect.promise(async () =>
    recordActivity(ctx, {
      entityType: 'wiki_page',
      entityId: page.id,
      action: 'updated',
      diff: buildWikiPageUpdateDiff({ content: newContent }),
    }),
  )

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

const decodePatchWikiPage = Schema.decodeUnknownResult(PatchWikiPageInputSchema)

export const patchWikiPage = Effect.fn('patchWikiPage')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean; url: string }, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodePatchWikiPage, input)
  const retryable = data.op === 'append_to_page' || data.op === 'set_frontmatter'

  const applyPatch = Effect.fn('applyPatch')(function* (
    remaining: number,
  ): Effect.fn.Return<{ ok: boolean; url: string }, unknown, SecureRandom.SecureRandom> {
    const page = yield* Effect.tryPromise({
      catch: identity,
      try: async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId),
    })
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
