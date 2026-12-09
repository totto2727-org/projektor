import { Effect, Predicate, Result, Schema, String } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { CreatePageSchema, SlugSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import { drizzle, schema } from '#db'
import { isUniqueConstraintError } from '#services/errors.ts'

import { recordActivity } from './activity.ts'
import { ConflictError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import { prepareQuery } from './sql.ts'
import type { ServiceCtx } from './types.ts'
import { parseWikiFrontmatter, stripTemplateFlag } from './wiki-frontmatter.ts'
import type { WikiFrontmatterMeta } from './wiki-frontmatter.ts'
import { buildResolveIncomingLinksStatement, buildWikiLinksReindexStatements, foldWikiTitle } from './wiki-links.ts'
import { isIdShapedSlug } from './wiki-lookup.ts'
import { buildFtsInsertStatements } from './wiki-page-fts.ts'
import { assertWikiPageVisible, resolvePageByIdOrSlug } from './wiki-page-resolve.ts'
import { newSearchRowid } from './wiki-page-search-rowid.ts'
import {
  assertSlugAvailable,
  assertSlugNotIdShaped,
  authorizeWikiPageCreate,
  RESERVED_WIKI_SLUGS,
  slugify,
} from './wiki-page-validation.ts'
import { wikiWriteUuid } from './wiki-page-write.ts'
import { notifyWikiWatchers } from './wiki-watchers.ts'

type CreatedWikiPage = WikiFrontmatterMeta & {
  id: string
  slug: string
  projectId?: string
  url: string
}

/*
 * PROJ-491 (R9): resolves create_wiki_page's `templateSlug` to seed content — the target
 * must exist and carry frontmatter `template: true`, or this throws a ValidationError
 * rather than silently falling back to blank content. Strips the `template` flag itself
 * out of the seeded content (a page created from a template isn't itself a template).
 */
const resolveTemplateContent = async function resolveTemplateContent(
  ctx: ServiceCtx,
  templateSlug: string,
): Promise<string> {
  const template = await resolvePageByIdOrSlug(ctx.db, templateSlug, ctx.workspaceId).catch((caughtError: unknown) => {
    if (caughtError instanceof NotFoundError) {
      throw new ValidationError(
        validationIssues([`templateSlug '${templateSlug}' does not resolve to an existing page`]),
      )
    }
    throw caughtError
  })
  await assertWikiPageVisible(ctx, template.projectId)
  const meta = parseWikiFrontmatter(template.content)
  if (!meta.isTemplate) {
    throw new ValidationError(
      validationIssues([`Page '${templateSlug}' is not a template (missing frontmatter template: true)`]),
    )
  }
  return stripTemplateFlag(template.content)
}

const PREFIX_START_INDEX = 0
const RANDOM_SLUG_SUFFIX_LENGTH = 8

/*
 * PROJ-517: slugify's charset can't produce "/", but a symbol-only or non-Latin title
 * can still derive an empty or over-length slug — run it through the same SlugSchema
 * the custom-slug path is validated against rather than trusting it. A title that
 * fails this (CJK, emoji-only, etc.) still gets a usable page: fall back to a short
 * opaque slug rather than hard-failing creation, since the title itself (unconstrained
 * by SlugSchema) remains the actual display name.
 */
const decodeSlug = Schema.decodeUnknownResult(SlugSchema)
const decodeCreatePage = Schema.decodeUnknownResult(CreatePageSchema)

const deriveSlugFromTitle = Effect.fn('deriveSlugFromTitle')(function* (
  title: string,
): Effect.fn.Return<string, unknown, SecureRandom.SecureRandom> {
  const derivedSlug = decodeSlug(slugify(title))
  if (Result.isFailure(derivedSlug)) {
    return `page-${(yield* wikiWriteUuid).slice(PREFIX_START_INDEX, RANDOM_SLUG_SUFFIX_LENGTH)}`
  }
  /*
   * PROJ-811/812: a title that derives a reserved or id-shaped slug gets a suffix
   * instead (a page titled "Search" becomes search-page), so it stays loadable.
   */
  const slug = derivedSlug.success
  const needsSuffix = RESERVED_WIKI_SLUGS.has(slug) || isIdShapedSlug(slug)
  return needsSuffix ? `${slug}-page` : slug
})

const buildCreateWikiPageInsertStatement = function buildCreateWikiPageInsertStatement(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  fields: Readonly<{
    id: string
    projectId: string | undefined
    slug: string
    title: string
    content: string
    parentId: string | undefined
    now: number
    meta: ReturnType<typeof parseWikiFrontmatter>
  }>,
): D1PreparedStatement {
  const { id, projectId, slug, title, content, parentId, now, meta } = fields
  const insertPage = orm.insert(schema.wikiPages)
  const pageValues = fieldsInOrder([
    ['id', id],
    // PROJ-816
    ['searchRowid', newSearchRowid()],
    ['workspaceId', ctx.workspaceId],
    ['projectId', projectId],
    ['slug', slug],
    ['title', title],
    ['titleFold', foldWikiTitle(title)],
    ['content', content],
    ['parentId', parentId],
    ['createdById', ctx.userId],
    ['updatedById', ctx.userId],
    ['createdAt', now],
    ['updatedAt', now],
    ['type', meta.type],
    ['tags', meta.tags],
    ['status', meta.status],
    ['verifiedAt', meta.verifiedAt],
    ['verifiedBy', meta.verifiedBy],
    ['owners', meta.owners],
    ['verifyInterval', meta.verifyInterval],
    ['isTemplate', meta.isTemplate],
  ])
  return prepareQuery(ctx.db, insertPage.values(pageValues).toSQL())
}

/*
 * PROJ-483: assertSlugAvailable-then-insert isn't atomic — a concurrent create can win
 * the race between the check and this insert. Surface the resulting unique-index
 * violation as a structured conflict, not a raw 500.
 */
const writeCreateWikiPageBatch = async function writeCreateWikiPageBatch(
  ctx: ServiceCtx,
  statements: D1PreparedStatement[],
  slug: string,
): Promise<void> {
  try {
    await ctx.db.batch(statements)
  } catch (caughtError) {
    if (isUniqueConstraintError(caughtError)) {
      throw new ConflictError(`Slug '${slug}' is already in use`)
    }
    throw caughtError
  }
}

/*
 * PROJ-493 (R11): a subtree watcher on an ancestor is notified of a page newly created
 * underneath them (there's no possible DIRECT watch on `id` yet — it didn't exist until
 * this insert). Template pages never notify (see wiki-watchers.ts).
 */
const finalizeWikiPageCreate = async function finalizeWikiPageCreate(
  ctx: ServiceCtx,
  fields: Readonly<{
    id: string
    parentId: string | undefined
    slug: string
    title: string
    meta: ReturnType<typeof parseWikiFrontmatter>
  }>,
): Promise<void> {
  const { id, parentId, slug, title, meta } = fields
  await recordActivity(ctx, { action: 'created', entityId: id, entityType: 'wiki_page' })
  if (!meta.isTemplate) {
    await notifyWikiWatchers(ctx, { action: 'created', pageId: id, parentId, slug, title })
  }
}

const prepareWikiPageContent = async function prepareWikiPageContent(
  ctx: ServiceCtx,
  {
    parentId,
    projectId,
    templateSlug,
    content,
  }: {
    parentId: string | undefined
    projectId: string | undefined
    templateSlug: string | undefined
    content: string | undefined
  },
): Promise<string> {
  await authorizeWikiPageCreate(ctx, { parentId, projectId })

  return Predicate.isNotNullish(templateSlug) && String.isNonEmpty(templateSlug)
    ? resolveTemplateContent(ctx, templateSlug)
    : (content ?? '')
}

const insertWikiPage = async function insertWikiPage(
  ctx: ServiceCtx,
  orm: ReturnType<typeof drizzle<typeof schema>>,
  {
    content,
    id,
    meta,
    now,
    parentId,
    projectId,
    slug,
    title,
  }: {
    content: string
    id: string
    meta: WikiFrontmatterMeta
    now: number
    parentId: string | undefined
    projectId: string | undefined
    slug: string
    title: string
  },
): Promise<void> {
  const insertStatement = buildCreateWikiPageInsertStatement(ctx, orm, {
    content,
    id,
    meta,
    now,
    parentId,
    projectId,
    slug,
    title,
  })
  /*
   * PROJ-485: parse [[Target]]/URL links out of the new page's content into wiki_links.
   * PROJ-511: resolution (the async reads inside this call) happens before any of these
   * statements exist, so by the time the batch below runs there's nothing left to throw
   * mid-write — the content row, its FTS mirror, and its wiki_links all land atomically.
   */
  const linkStatements = await buildWikiLinksReindexStatements(ctx, orm, { id, content })
  /*
   * PROJ-814: other pages' links whose raw text names this page by its title/slug and
   * are still unresolved (created before this page existed) become resolved to it now,
   * without those pages needing to be re-saved.
   */
  const incomingLinkStatement = buildResolveIncomingLinksStatement(ctx, { id, slug, title })

  await writeCreateWikiPageBatch(
    ctx,
    [
      insertStatement,
      ...buildFtsInsertStatements(ctx, id, { title, content, tags: meta.tags }),
      ...linkStatements,
      incomingLinkStatement,
    ],
    slug,
  )
}

export const createWikiPage = Effect.fn('createWikiPage')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<CreatedWikiPage, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodeCreatePage, input)
  const { title, projectId, parentId, slug: customSlug, templateSlug } = data

  const content = yield* Effect.promise(async () =>
    prepareWikiPageContent(ctx, {
      parentId,
      projectId,
      templateSlug,
      content: data.content,
    }),
  )

  const orm = drizzle(ctx.db, { schema })
  if (Predicate.isNotNullish(customSlug)) {
    assertSlugNotIdShaped(customSlug)
  }
  const slug = customSlug ?? (yield* deriveSlugFromTitle(title))
  yield* Effect.promise(async () => assertSlugAvailable(orm, ctx.workspaceId, { slug }))
  const id = yield* wikiWriteUuid
  const now = currentEpochSeconds()
  /*
   * PROJ-488 (R6): parse+validate the optional frontmatter block up front, so an
   * invalid frontmatter throws before any row is written (never a partial create).
   */
  const meta = parseWikiFrontmatter(content)

  yield* Effect.promise(async () =>
    insertWikiPage(ctx, orm, { content, id, meta, now, parentId, projectId, slug, title }),
  )
  yield* Effect.promise(async () => finalizeWikiPageCreate(ctx, { id, meta, parentId, slug, title }))
  return {
    ...fieldsInOrder([
      ['id', id],
      ['slug', slug],
      ['projectId', projectId],
      ['url', wikiPagePath(slug)],
    ]),
    ...meta,
  }
}, Effect.uninterruptible)
