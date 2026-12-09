import { and, eq } from 'drizzle-orm'
import { Array, Effect, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { UpdatePageSchema, wikiRevisionAt } from '#contracts/inputs/wiki.ts'
import type { ParentMove } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import type { WikiFreshness } from '#contracts/wiki-freshness.ts'
import { drizzle, schema } from '#db'
import { isUniqueConstraintError } from '#services/errors.ts'

import { recordActivity } from './activity.ts'
import { ConflictError, NotFoundError } from './errors.ts'
import { prepareQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { computeFreshness } from './wiki-freshness.ts'
import { parseWikiFrontmatter, stampWikiFrontmatterVerification } from './wiki-frontmatter.ts'
import type { WikiFrontmatterMeta } from './wiki-frontmatter.ts'
import {
  buildResolveIncomingLinksStatement,
  buildUnresolveStaleIncomingLinksStatement,
  buildWikiLinksReindexStatements,
  healTitleFolds,
} from './wiki-links.ts'
import { buildFtsReindexStatements } from './wiki-page-fts.ts'
import { resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import {
  assertSlugAvailable,
  assertSlugNotIdShaped,
  requireWikiWrite,
  authorizeWikiPageUpdate,
} from './wiki-page-validation.ts'
import {
  batchGuarded,
  buildWikiPageUpdateDiff,
  buildWikiPageUpdateSet,
  buildWikiRevisionStatement,
  getLatestRevisionId,
  staleConflict,
  StaleWikiWriteError,
  wikiWriteUuid,
} from './wiki-page-write.ts'
import { notifyWikiWatchers } from './wiki-watchers.ts'

/*
 * PROJ-511: the tags column isn't part of `data` for a title-only update (content
 * undefined, so frontmatter was never reparsed) — read it so the FTS row being rebuilt
 * doesn't lose the page's existing tags. A plain read before any write statement is
 * built, not a read sandwiched between writes, so it carries none of the old
 * read-after-write ordering risk this function used to have.
 */
const currentPageTags = async function currentPageTags(
  orm: ReturnType<typeof drizzle<typeof schema>>,
  ctx: ServiceCtx,
  id: string,
): Promise<string[]> {
  const row = await orm
    .select({ tags: schema.wikiPages.tags })
    .from(schema.wikiPages)
    .where(and(eq(schema.wikiPages.id, id), eq(schema.wikiPages.workspaceId, ctx.workspaceId)))
    .get()
  return row?.tags ?? []
}

const buildWikiRedirectStatement = Effect.fn('buildWikiRedirectStatement')(function* (
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle>,
  {
    now,
    page,
  }: Readonly<{
    now: number
    page: Pick<Awaited<ReturnType<typeof resolvePageByIdOrSlug>>, 'id' | 'slug'>
  }>,
): Effect.fn.Return<D1PreparedStatement, unknown, SecureRandom.SecureRandom> {
  const insertRedirect = orm.insert(schema.wikiRedirects)
  const redirectValues = fieldsInOrder([
    ['id', yield* wikiWriteUuid],
    ['workspaceId', ctx.workspaceId],
    ['oldSlug', page.slug],
    ['pageId', page.id],
    ['createdAt', now],
  ])
  const redirect = insertRedirect.values(redirectValues)
  const redirectTarget = Array.make(schema.wikiRedirects.workspaceId, schema.wikiRedirects.oldSlug)
  const redirectSet = fieldsInOrder([
    ['pageId', page.id],
    ['createdAt', now],
  ])
  const redirectConflict = fieldsInOrder([
    ['target', redirectTarget],
    ['set', redirectSet],
  ])
  return prepareQuery(ctx.db, redirect.onConflictDoUpdate(redirectConflict).toSQL())
})

interface WikiPageEdit {
  orm: ReturnType<typeof drizzle<typeof schema>>
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>
  now: number
  isRename: boolean
  meta: ReturnType<typeof parseWikiFrontmatter> | undefined
  slug: string | undefined
}

/*
 * Builds the batch of statements for a single updateWikiPage call — content revision
 * snapshot, the page row update itself, FTS/link reindex, and the redirect upsert on
 * rename. Extracted from updateWikiPage to keep that function's own complexity/length
 * down; behavior (including the PROJ-511 atomicity guarantee — all of this lands in one
 * ctx.db.batch() call in the caller) is unchanged.
 */
const buildUpdateWikiPageStatements = Effect.fn('buildUpdateWikiPageStatements')(function* (
  ctx: ServiceCtx,
  { orm, page, now, isRename, meta }: WikiPageEdit,
  fields: Readonly<{
    title?: string
    content?: string
    parent?: ParentMove
    slug?: string
    summary?: string
  }>,
): Effect.fn.Return<D1PreparedStatement[], unknown, SecureRandom.SecureRandom> {
  const { title, content, parent, slug, summary } = fields
  const statements: D1PreparedStatement[] = []

  if (Predicate.isNotNullish(content)) {
    /*
     * PROJ-484: title snapshot is the page's title as of THIS revision (i.e. before
     * this update applies any new title) — consistent with content, which snapshots
     * the pre-edit value too. summary is this edit's optional changelog note.
     */
    statements.push(yield* buildWikiRevisionStatement(ctx, orm, { now, page, readSummary: () => summary }))
  }

  const setData = buildWikiPageUpdateSet(now, ctx.userId, { content, meta, parent, slug, title })
  const pageUpdate = orm.update(schema.wikiPages).set(setData).where(eq(schema.wikiPages.id, page.id))
  statements.push(prepareQuery(ctx.db, pageUpdate.toSQL()))

  /*
   * FTS and link-graph reindex statements are built separately by the caller (both need
   * an async lookup — current tags / link-target resolution — before their statements
   * exist) and concatenated onto this array; see updateWikiPage.
   */

  if (isRename) {
    /*
     * Upsert: the old slug may already carry a stale redirect from an earlier rename
     * of some other page — this rename takes ownership of it.
     */
    statements.push(yield* buildWikiRedirectStatement(ctx, orm, { now, page }))
  }

  return statements
})

/*
 * PROJ-486/PROJ-520: FTS is only reindexed when title or content actually changed — a
 * parentId/slug-only update leaves the FTS mirror row untouched, matching the old
 * reindexWikiFts's early-return. PROJ-485: outgoing links are derived purely from
 * content, so they're only reindexed when content actually changed.
 */
const buildUpdateWikiPageReindexStatements = async function buildUpdateWikiPageReindexStatements(
  ctx: ServiceCtx,
  { orm, page, meta }: WikiPageEdit,
  fields: Readonly<{
    title: string | undefined
    content: string | undefined
  }>,
): Promise<D1PreparedStatement[]> {
  const { title, content } = fields
  const statements: D1PreparedStatement[] = []
  if (Predicate.isNotNullish(title) || Predicate.isNotNullish(content)) {
    const finalTitle = title ?? page.title
    const finalContent = content ?? page.content
    const tags = Predicate.isNotNullish(meta) ? meta.tags : await currentPageTags(orm, ctx, page.id)
    statements.push(...buildFtsReindexStatements(ctx, page.id, { title: finalTitle, content: finalContent, tags }))
  }
  if (Predicate.isNotNullish(content)) {
    statements.push(...(await buildWikiLinksReindexStatements(ctx, orm, { id: page.id, content })))
  }
  return statements
}

/*
 * PROJ-483: assertSlugAvailable-then-update isn't atomic — a concurrent rename can win
 * the race between the check and this update. Surface the resulting unique-index
 * violation as a structured conflict, not a raw 500.
 */
const writeUpdateWikiPageBatch = async function writeUpdateWikiPageBatch(
  ctx: ServiceCtx,
  { page, isRename, slug }: WikiPageEdit,
  statements: D1PreparedStatement[],
): Promise<void> {
  try {
    await batchGuarded(ctx, page, statements)
  } catch (caughtError) {
    if (caughtError instanceof StaleWikiWriteError) {
      throw staleConflict(await getLatestRevisionId(ctx.db, page.id))
    }
    if (isRename && isUniqueConstraintError(caughtError)) {
      throw new ConflictError(`Slug '${slug}' is already in use`)
    }
    throw caughtError
  }
}

/*
 * PROJ-493 (R11): covers plain edits, verify_wiki_page, and restore (all routed through
 * this function). meta is only recomputed when content changed — otherwise fall back to
 * the page's existing isTemplate, which this write left untouched.
 */
const finalizeWikiPageUpdate = async function finalizeWikiPageUpdate(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  fields: Readonly<{
    title: string | undefined
    content: string | undefined
    parent?: ParentMove
    slug: string | undefined
    meta: ReturnType<typeof parseWikiFrontmatter> | undefined
  }>,
): Promise<void> {
  const { title, content, parent, slug, meta } = fields
  await recordActivity(ctx, {
    entityType: 'wiki_page',
    entityId: page.id,
    action: 'updated',
    diff: buildWikiPageUpdateDiff({ content, title }),
  })

  const isTemplate = meta?.isTemplate ?? page.isTemplate
  if (!isTemplate) {
    const watcherParentId = parent?.kind === 'root' ? undefined : (parent?.parentId ?? page.parentId)
    await notifyWikiWatchers(ctx, {
      pageId: page.id,
      parentId: watcherParentId,
      slug: slug ?? page.slug,
      title: title ?? page.title,
      action: 'updated',
    })
  }
}

const appendWikiIncomingLinkUpdates = async function appendWikiIncomingLinkUpdates(
  ctx: ServiceCtx,
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>,
  {
    title,
    slug,
    isRename,
    statements,
  }: { title: string | undefined; slug: string | undefined; isRename: boolean; statements: D1PreparedStatement[] },
): Promise<void> {
  const titleChanged = Predicate.isNotNullish(title) && title !== page.title
  if (titleChanged || isRename) {
    // PROJ-818: link folds must be filled before matching
    await healTitleFolds(ctx)
    const finalTitle = title ?? page.title
    const finalSlug = slug ?? page.slug
    statements.push(
      buildResolveIncomingLinksStatement(
        ctx,
        fieldsInOrder([
          ['id', page.id],
          ['title', finalTitle],
          ['slug', finalSlug],
        ]),
      ),
      buildUnresolveStaleIncomingLinksStatement(
        ctx,
        fieldsInOrder([
          ['id', page.id],
          ['title', finalTitle],
          ['slug', finalSlug],
        ]),
        fieldsInOrder([
          ['title', page.title],
          ['slug', page.slug],
        ]),
      ),
    )
  }
}

const decodeUpdatePage = Schema.decodeUnknownResult(UpdatePageSchema, { onExcessProperty: 'error' })

export const updateWikiPage = Effect.fn('updateWikiPage')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
  input: unknown,
): Effect.fn.Return<{ ok: boolean; url: string }, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeStrictEffectWith(decodeUpdatePage, input)
  const { title, content, parent, slug, summary } = data
  const page = yield* Effect.promise(async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId))
  const { now, orm } = yield* Effect.promise(async () => authorizeWikiPageUpdate(ctx, page, data))

  /*
   * PROJ-488 (R6): parse+validate frontmatter up front (before any write) when content
   * changes, so invalid frontmatter throws before the revision insert below — never a
   * partial update. `undefined` (not reparsed) means the update doesn't touch content,
   * so buildWikiPageUpdateSet leaves the page's existing metadata columns untouched.
   */
  const meta = Predicate.isNotNullish(content) ? parseWikiFrontmatter(content) : undefined

  /*
   * PROJ-483: renaming the slug — check the new slug isn't already live, then leave a
   * redirect from the old slug to this page so existing links keep resolving.
   */
  const isRename = Predicate.isNotNullish(slug) && slug !== page.slug
  if (isRename) {
    assertSlugNotIdShaped(slug)
    yield* Effect.promise(async () => assertSlugAvailable(orm, ctx.workspaceId, { slug, excludePageId: page.id }))
  }

  /*
   * PROJ-484: a revision snapshots a CONTENT edit; a title-only update (content
   * undefined) has nothing to diff against later, so it doesn't create a revision row
   * and any `summary` passed alongside a title-only update is silently dropped rather
   * than stored somewhere with no corresponding snapshot.
   *
   * PROJ-520 / PROJ-919: the revision pointer only advances on a content edit, so
   * baseRevision (the check above) says nothing about metadata. What stops a
   * title/slug/parent-only write from being silently overwritten is the write guard:
   * it compares the page's `version`, which every write bumps, so a write that lands
   * between this call's read and its batch → 409, whatever it changed. Callers that
   * hold no base at all — moves (parent only) and renames from the web UI, and any
   * MCP caller that omits baseRevision — are last-write-wins against writes that
   * finished before their request arrived; that's documented on update_wiki_page.
   * PROJ-511: every statement below is collected, not awaited, and executed as one
   * ctx.db.batch() call — the content write, its revision snapshot, its wiki_fts
   * mirror, and its wiki_links reindex all land atomically. A throw anywhere in the
   * resolution work above (frontmatter parse, link-target resolution inside
   * buildWikiLinksReindexStatements) happens before any of these exist, so it can no
   * longer leave the page updated with a stale/wiped links or FTS row.
   */
  const edit = { orm, page, now, isRename, meta, slug }
  const statements = yield* buildUpdateWikiPageStatements(ctx, edit, { content, parent, slug, summary, title })
  statements.push(
    ...(yield* Effect.promise(async () => buildUpdateWikiPageReindexStatements(ctx, edit, { content, title }))),
  )

  /*
   * PROJ-814: a title and/or slug change can make this page newly match (or stop
   * matching) other pages' raw link text — re-resolve both directions in the same
   * batch as the rename itself.
   */
  yield* Effect.promise(async () => appendWikiIncomingLinkUpdates(ctx, page, { title, slug, isRename, statements }))

  yield* Effect.promise(async () => writeUpdateWikiPageBatch(ctx, edit, statements))
  yield* Effect.promise(async () => finalizeWikiPageUpdate(ctx, page, { content, meta, parent, slug, title }))

  return { ok: true, url: wikiPagePath(slug ?? page.slug) }
}, Effect.uninterruptible)

interface WikiVerificationReply {
  freshness?: WikiFreshness
  ok: true
  url: string
  verifiedAt: WikiFrontmatterMeta['verifiedAt']
  verifiedBy: WikiFrontmatterMeta['verifiedBy']
}

const wikiVerificationReply = function wikiVerificationReply(
  meta: WikiFrontmatterMeta,
  page: Pick<Awaited<ReturnType<typeof resolvePageByIdOrSlug>>, 'slug'>,
  now: number,
): WikiVerificationReply {
  const freshness = computeFreshness({
    verifiedAt: meta.verifiedAt,
    verifyInterval: meta.verifyInterval,
    status: meta.status,
    now,
  })
  return fieldsInOrder([
    ['ok', true],
    ['verifiedAt', meta.verifiedAt],
    ['verifiedBy', meta.verifiedBy],
    ['url', wikiPagePath(page.slug)],
    ['freshness', freshness],
  ])
}

/*
 * PROJ-489 (R7): stamps verified_at/verified_by using the CALLING user's identity —
 * never a caller-supplied value, so an agent can't backdate/forge another user's
 * verification. Frontmatter (not just the denormalized columns) is the canonical source
 * (PRD principle 1), so this rewrites the page's content frontmatter block and routes
 * through updateWikiPage's normal content-write path (revision snapshot, frontmatter
 * re-parse into columns, FTS/link reindex, activity log) rather than UPDATE-ing the
 * verified_at/verified_by columns directly — that would drift out of sync with content
 * the moment someone next makes an unrelated content-only edit (parseWikiFrontmatter
 * would re-parse the page's still-stale frontmatter and silently wipe the stamp).
 */
export const verifyWikiPage = Effect.fn('verifyWikiPage')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
): Effect.fn.Return<WikiVerificationReply, unknown, SecureRandom.SecureRandom> {
  const page = yield* Effect.promise(async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId))
  yield* Effect.promise(async () => requireWikiWrite(ctx, page.projectId))

  const orm = drizzle(ctx.db, { schema })
  const user = yield* Effect.promise(async () =>
    orm.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, ctx.userId)).get(),
  )
  if (!user) {
    return yield* Effect.fail(new NotFoundError('Calling user not found'))
  }

  /*
   * PROJ-489: stamping the frontmatter is a read-modify-write of the WHOLE content, so
   * without a base revision a content edit landing between the read and the write would
   * be silently reverted by a verification click — exactly the loss PROJ-484 added
   * optimistic locking for. Read the base revision id BEFORE the content it describes:
   * a writer racing us either lands before both reads (we stamp on top of their edit) or
   * bumps the latest revision past our base (updateWikiPage rejects with a conflict).
   */
  const baseRevisionId = yield* Effect.promise(async () => getLatestRevisionId(ctx.db, page.id))
  const current = yield* Effect.promise(async () => resolvePageByIdOrSlug(ctx.db, page.id, ctx.workspaceId))

  const now = currentEpochSeconds()
  const newContent = stampWikiFrontmatterVerification(current.content, now, user.email)
  yield* updateWikiPage(
    ctx,
    page.id,
    fieldsInOrder([
      ['content', newContent],
      ['summary', 'Verified'],
      ['baseRevision', wikiRevisionAt(baseRevisionId)],
    ]),
  )

  /*
   * Re-derive from the same frontmatter just written, so the response matches exactly
   * what a subsequent read would parse back out (rather than re-fetching the page).
   */
  const meta = parseWikiFrontmatter(newContent)
  return wikiVerificationReply(meta, page, now)
}, Effect.uninterruptible)
