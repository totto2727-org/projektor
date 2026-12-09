import { Effect, Predicate, Schema, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeStrictEffectWith } from '#contracts/inputs/common.ts'
import { UpdatePageSchema, wikiRevisionAt } from '#contracts/inputs/wiki.ts'
import type { ParentMove } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import type { WikiFreshness } from '#contracts/wiki-freshness.ts'
import { decodeStringArrayJson } from '#db/decoders.ts'
import { d1Commands } from '#db/reylo.ts'
import { isUniqueConstraintError } from '#services/errors.ts'

import { recordActivity } from './activity.ts'
import { ConflictError, NotFoundError } from './errors.ts'
import findUserEmailByIdQuery from './sql/find-user-email-by-id.sql'
import findWikiPageTagsQuery from './sql/find-wiki-page-tags.sql'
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
  authorizeWikiPageUpdate,
  requireWikiWrite,
} from './wiki-page-validation.ts'
import {
  batchGuarded,
  buildWikiPageUpdateDiff,
  buildWikiPageUpdateStatement,
  buildWikiRevisionStatement,
  getLatestRevisionId,
  staleConflict,
  StaleWikiWriteError,
  wikiWriteUuid,
} from './wiki-page-write.ts'
import { notifyWikiWatchers } from './wiki-watchers.ts'

const currentPageTags = Effect.fn('currentPageTags')(function* (ctx: ServiceCtx, id: string) {
  const row = yield* d1Commands(ctx.db).run(findWikiPageTagsQuery, { id, workspaceId: ctx.workspaceId })
  return row ? yield* decodeStringArrayJson('currentPageTags', row.tags) : []
})

const buildWikiRedirectStatement = Effect.fn('buildWikiRedirectStatement')(function* (
  ctx: ServiceCtx,
  {
    now,
    page,
  }: Readonly<{
    now: number
    page: Pick<Awaited<ReturnType<typeof resolvePageByIdOrSlug>>, 'id' | 'slug'>
  }>,
): Effect.fn.Return<D1PreparedStatement, unknown, SecureRandom.SecureRandom> {
  return ctx.db
    .prepare(
      `INSERT INTO wiki_redirects (id, workspace_id, old_slug, page_id, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, old_slug) DO UPDATE SET page_id = excluded.page_id, created_at = excluded.created_at`,
    )
    .bind(yield* wikiWriteUuid, ctx.workspaceId, page.slug, page.id, now)
})

interface WikiPageEdit {
  page: Awaited<ReturnType<typeof resolvePageByIdOrSlug>>
  now: number
  isRename: boolean
  meta: ReturnType<typeof parseWikiFrontmatter> | undefined
  slug: string | undefined
}

const buildUpdateWikiPageStatements = Effect.fn('buildUpdateWikiPageStatements')(function* (
  ctx: ServiceCtx,
  { page, now, isRename, meta }: WikiPageEdit,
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
    statements.push(yield* buildWikiRevisionStatement(ctx, { now, page, readSummary: () => summary }))
  }

  statements.push(
    buildWikiPageUpdateStatement(ctx.db, page.id, {
      content,
      meta,
      now,
      parent,
      slug,
      title,
      updatedById: ctx.userId,
    }),
  )

  if (isRename) {
    statements.push(yield* buildWikiRedirectStatement(ctx, { now, page }))
  }

  return statements
})

const buildUpdateWikiPageReindexStatements = Effect.fn('buildUpdateWikiPageReindexStatements')(function* (
  ctx: ServiceCtx,
  { page, meta }: WikiPageEdit,
  fields: Readonly<{
    title: string | undefined
    content: string | undefined
  }>,
) {
  const { title, content } = fields
  const statements: D1PreparedStatement[] = []
  if (Predicate.isNotNullish(title) || Predicate.isNotNullish(content)) {
    const finalTitle = title ?? page.title
    const finalContent = content ?? page.content
    const tags = Predicate.isNotNullish(meta) ? meta.tags : yield* currentPageTags(ctx, page.id)
    statements.push(...buildFtsReindexStatements(ctx, page.id, { title: finalTitle, content: finalContent, tags }))
  }
  if (Predicate.isNotNullish(content)) {
    statements.push(
      ...(yield* Effect.promise(async () => buildWikiLinksReindexStatements(ctx, { id: page.id, content }))),
    )
  }
  return statements
})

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
  const page = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId),
  })
  const { now } = yield* Effect.tryPromise({
    catch: identity,
    try: async () => authorizeWikiPageUpdate(ctx, page, data),
  })

  const meta = Predicate.isNotNullish(content) ? parseWikiFrontmatter(content) : undefined

  const isRename = Predicate.isNotNullish(slug) && slug !== page.slug
  if (isRename) {
    assertSlugNotIdShaped(slug)
    yield* Effect.tryPromise({
      catch: identity,
      try: async () => assertSlugAvailable(ctx.db, ctx.workspaceId, { slug, excludePageId: page.id }),
    })
  }

  const edit: WikiPageEdit = { page, now, isRename, meta, slug }
  const statements = yield* buildUpdateWikiPageStatements(ctx, edit, { content, parent, slug, summary, title })
  statements.push(...(yield* buildUpdateWikiPageReindexStatements(ctx, edit, { content, title })))

  yield* Effect.promise(async () => appendWikiIncomingLinkUpdates(ctx, page, { title, slug, isRename, statements }))

  yield* Effect.tryPromise({ catch: identity, try: async () => writeUpdateWikiPageBatch(ctx, edit, statements) })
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

export const verifyWikiPage = Effect.fn('verifyWikiPage')(function* (
  ctx: ServiceCtx,
  idOrSlug: string,
): Effect.fn.Return<WikiVerificationReply, unknown, SecureRandom.SecureRandom> {
  const page = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolvePageByIdOrSlug(ctx.db, idOrSlug, ctx.workspaceId),
  })
  yield* Effect.tryPromise({ catch: identity, try: async () => requireWikiWrite(ctx, page.projectId) })

  const user = yield* d1Commands(ctx.db).run(findUserEmailByIdQuery, { id: ctx.userId })
  if (!user) {
    return yield* Effect.fail(new NotFoundError('Calling user not found'))
  }

  const baseRevisionId = yield* Effect.promise(async () => getLatestRevisionId(ctx.db, page.id))
  const current = yield* Effect.tryPromise({
    catch: identity,
    try: async () => resolvePageByIdOrSlug(ctx.db, page.id, ctx.workspaceId),
  })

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

  const meta = parseWikiFrontmatter(newContent)
  return wikiVerificationReply(meta, page, now)
}, Effect.uninterruptible)
