import { eq } from 'drizzle-orm'
import { Number } from 'effect'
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
import type { GuardedPage } from './wiki-page-write.ts'
import {
  applySectionOp,
  appendToPageEnd,
  extractSectionText,
  findSections,
  findUniqueSectionOrThrow,
  parseHeadingSections,
} from './wiki-section-markdown.ts'
import type { HeadingSection } from './wiki-section-markdown.ts'
import { notifyWikiWatchers } from './wiki-watchers.ts'

const { buildUnifiedDiff } = wikiData

const assertNoSectionPatchConflict = async function assertNoSectionPatchConflict(
  ctx: ServiceCtx,
  page: GuardedPage,
  currentSection: HeadingSection,
  data: Readonly<{ baseRevisionId: string | null; heading: string }>,
): Promise<void> {
  const currentRevisionId = await getLatestRevisionId(ctx.db, page.id)
  if (currentRevisionId === data.baseRevisionId) {
    return
  }
  const baseContent = await resolveBaseContent(ctx.db, page, data.baseRevisionId)
  /*
   * A heading that was absent — or ambiguous — at base but resolves uniquely now means
   * the section itself changed shape underneath the caller, so the empty base text
   * below (correctly) trips the conflict check.
   */
  const baseMatches = findSections(parseHeadingSections(baseContent), data.heading)
  const baseSectionText = hasSingleItem(baseMatches) ? extractSectionText(baseContent, baseMatches[0]) : ''
  const currentSectionText = extractSectionText(page.content, currentSection)
  if (baseSectionText !== currentSectionText) {
    throw new ConflictError(`Section '${data.heading}' has been modified since baseRevisionId; rebase and retry`, {
      currentRevisionId,
      diff: buildUnifiedDiff(baseSectionText, currentSectionText),
    })
  }
}

const resolveSectionPatchContent = async function resolveSectionPatchContent(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: Extract<PatchWikiPageInput, { op: 'append_to_section' | 'replace_section' | 'insert_after_heading' }>,
): Promise<string> {
  const currentSections = parseHeadingSections(page.content)
  const currentSection = findUniqueSectionOrThrow(currentSections, data.heading)
  await assertNoSectionPatchConflict(ctx, page, currentSection, data)
  return applySectionOp(page.content, currentSection, data)
}

const resolvePatchContent = async function resolvePatchContent(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: PatchWikiPageInput,
): Promise<string> {
  const currentContent = page.content
  if (data.op === 'append_to_page' || data.op === 'set_frontmatter') {
    await assertRevisionBelongsToPage(ctx.db, page.id, data.baseRevisionId)
    return data.op === 'append_to_page'
      ? appendToPageEnd(currentContent, data.text)
      : setWikiFrontmatterFields(currentContent, data.values)
  }
  return resolveSectionPatchContent(ctx, page, data)
}

/*
 * PROJ-810: append and set_frontmatter are recomputed from whatever the page holds
 * now, so when a concurrent write wins the guard they simply re-read and re-apply
 * (bounded). Section edits carry a caller-visible base, so they return the 409.
 */
const PATCH_RETRIES = 3

const patchWikiPageOnce = async function patchWikiPageOnce(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  data: PatchWikiPageInput,
): Promise<{ ok: boolean; url: string }> {
  await requireWikiWrite(ctx, page.projectId)
  const newContent = await resolvePatchContent(ctx, page, data)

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
  const revisionStatement = buildWikiRevisionStatement(ctx, orm, { now, page, readSummary: () => data.summary })

  const setData = buildWikiPageUpdateSet(now, ctx.userId, { content: newContent, meta })
  const updateStatement = prepareQuery(
    ctx.db,
    orm.update(schema.wikiPages).set(setData).where(eq(schema.wikiPages.id, page.id)).toSQL(),
  )

  const ftsStatements = buildFtsReindexStatements(ctx, page.id, page.title, newContent, meta.tags)
  const linkStatements = await buildWikiLinksReindexStatements(ctx, orm, page.id, newContent)

  await batchGuarded(ctx, page, [revisionStatement, updateStatement, ...ftsStatements, ...linkStatements])

  await recordActivity(ctx, {
    entityType: 'wiki_page',
    entityId: page.id,
    action: 'updated',
    diff: buildWikiPageUpdateDiff({ content: newContent }),
  })

  /*
   * PROJ-493 (R11): meta is always reparsed from newContent above (patches only touch
   * section bodies, so template status can't itself change here, but the check stays
   * consistent with the other write paths).
   */
  if (!meta.isTemplate) {
    await notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: page.parentId,
      slug: page.slug,
      title: page.title,
      action: 'updated',
    })
  }

  return { ok: true, url: wikiPagePath(page.slug) }
}

export const patchWikiPage = async function patchWikiPage(
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Promise<{ ok: boolean; url: string }> {
  const parsed = PatchWikiPageInputSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { data } = parsed
  const retryable = data.op === 'append_to_page' || data.op === 'set_frontmatter'

  // oxlint-disable-next-line rules/no-for-loops -- Only append and frontmatter patches retry stale writes, with at most three attempts in total.
  for (let attempt = 0; ; attempt = Number.increment(attempt)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Resolve the ID or slug again after a stale write so the next attempt reads the current page.
    const page = await resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId)
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Await the guarded write inside this try so a stale rejection reaches the retry check and other failures propagate.
      return await patchWikiPageOnce(ctx, page, data)
    } catch (caughtError) {
      if (!(caughtError instanceof StaleWikiWriteError)) {
        throw caughtError
      }
      if (!retryable || Number.increment(attempt) >= PATCH_RETRIES) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Read the current revision after the terminal stale write to construct the structured 409 conflict.
        throw staleConflict(await getLatestRevisionId(ctx.db, page.id))
      }
    }
  }
}
