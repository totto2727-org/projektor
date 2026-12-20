import { Effect, Predicate, Result, Schema, String, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith } from '#contracts/inputs/common.ts'
import { CreatePageSchema, SlugSchema } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import { SQLITE_FALSE, SQLITE_TRUE } from '#db'
import { sqlNullable } from '#db/reylo.ts'
import { isUniqueConstraintError } from '#services/errors.ts'

import { insertActivity } from './activity.ts'
import { ConflictError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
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

const resolveTemplateContent = Effect.fn('resolveTemplateContent')(function* (
  ctx: ServiceCtx,
  templateSlug: string,
): Effect.fn.Return<string, unknown> {
  const template = yield* Effect.tryPromise({
    catch: (caughtError) =>
      caughtError instanceof NotFoundError
        ? new ValidationError(validationIssues([`templateSlug '${templateSlug}' does not resolve to an existing page`]))
        : caughtError,
    try: async () => resolvePageByIdOrSlug(ctx.db, templateSlug, ctx.workspaceId),
  })
  yield* assertWikiPageVisible(ctx, template.projectId)
  const meta = parseWikiFrontmatter(template.content)
  if (!meta.isTemplate) {
    return yield* Effect.fail(
      new ValidationError(
        validationIssues([`Page '${templateSlug}' is not a template (missing frontmatter template: true)`]),
      ),
    )
  }
  return stripTemplateFlag(template.content)
})

const PREFIX_START_INDEX = 0
const RANDOM_SLUG_SUFFIX_LENGTH = 8

const decodeSlug = Schema.decodeUnknownResult(SlugSchema)
const decodeCreatePage = Schema.decodeUnknownResult(CreatePageSchema)

const deriveSlugFromTitle = Effect.fn('deriveSlugFromTitle')(function* (
  title: string,
): Effect.fn.Return<string, unknown, SecureRandom.SecureRandom> {
  const derivedSlug = decodeSlug(slugify(title))
  if (Result.isFailure(derivedSlug)) {
    return `page-${(yield* wikiWriteUuid).slice(PREFIX_START_INDEX, RANDOM_SLUG_SUFFIX_LENGTH)}`
  }
  const slug = derivedSlug.success
  const needsSuffix = RESERVED_WIKI_SLUGS.has(slug) || isIdShapedSlug(slug)
  return needsSuffix ? `${slug}-page` : slug
})

const buildCreateWikiPageInsertStatement = Effect.fn('buildCreateWikiPageInsertStatement')(function* (
  ctx: ServiceCtx,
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
): Effect.fn.Return<D1PreparedStatement, never, SecureRandom.SecureRandom> {
  const { id, projectId, slug, title, content, parentId, now, meta } = fields
  const searchRowid = yield* newSearchRowid()
  return ctx.db
    .prepare(
      `INSERT INTO wiki_pages (
        id, search_rowid, workspace_id, project_id, slug, title, title_fold, content,
        parent_id, created_by_id, updated_by_id, created_at, updated_at,
        type, tags, status, verified_at, verified_by, owners, verify_interval, is_template
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      searchRowid,
      ctx.workspaceId,
      sqlNullable(projectId),
      slug,
      title,
      foldWikiTitle(title),
      content,
      sqlNullable(parentId),
      ctx.userId,
      ctx.userId,
      now,
      now,
      sqlNullable(meta.type),
      JSON.stringify(meta.tags),
      sqlNullable(meta.status),
      sqlNullable(meta.verifiedAt),
      sqlNullable(meta.verifiedBy),
      JSON.stringify(meta.owners),
      sqlNullable(meta.verifyInterval),
      meta.isTemplate ? SQLITE_TRUE : SQLITE_FALSE,
    )
})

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

const finalizeWikiPageCreate = Effect.fn('finalizeWikiPageCreate')(function* (
  ctx: ServiceCtx,
  fields: Readonly<{
    id: string
    parentId: string | undefined
    slug: string
    title: string
    meta: ReturnType<typeof parseWikiFrontmatter>
  }>,
): Effect.fn.Return<void, never, SecureRandom.SecureRandom> {
  const { id, parentId, slug, title, meta } = fields
  yield* insertActivity(ctx, { action: 'created', entityId: id, entityType: 'wiki_page' })
  if (!meta.isTemplate) {
    yield* notifyWikiWatchers(ctx, { action: 'created', pageId: id, parentId, slug, title })
  }
})

const prepareWikiPageContent = Effect.fn('prepareWikiPageContent')(function* (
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
): Effect.fn.Return<string, unknown> {
  yield* authorizeWikiPageCreate(ctx, { parentId, projectId })

  return Predicate.isNotNullish(templateSlug) && String.isNonEmpty(templateSlug)
    ? yield* resolveTemplateContent(ctx, templateSlug)
    : (content ?? '')
})

const insertWikiPage = Effect.fn('insertWikiPage')(function* (
  ctx: ServiceCtx,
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
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const insertStatement = yield* buildCreateWikiPageInsertStatement(ctx, {
    content,
    id,
    meta,
    now,
    parentId,
    projectId,
    slug,
    title,
  })
  const linkStatements = yield* buildWikiLinksReindexStatements(ctx, { id, content })
  const incomingLinkStatement = buildResolveIncomingLinksStatement(ctx, { id, slug, title })
  const ftsStatements = yield* buildFtsInsertStatements(ctx, id, { title, content, tags: meta.tags })

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      writeCreateWikiPageBatch(
        ctx,
        [insertStatement, ...ftsStatements, ...linkStatements, incomingLinkStatement],
        slug,
      ),
  })
})

export const createWikiPage = Effect.fn('createWikiPage')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<CreatedWikiPage, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodeCreatePage, input)
  const { title, projectId, parentId, slug: customSlug, templateSlug } = data

  const content = yield* prepareWikiPageContent(ctx, {
    parentId,
    projectId,
    templateSlug,
    content: data.content,
  })

  if (Predicate.isNotNullish(customSlug)) {
    yield* assertSlugNotIdShaped(customSlug)
  }
  const slug = customSlug ?? (yield* deriveSlugFromTitle(title))
  yield* Effect.tryPromise({ catch: identity, try: async () => assertSlugAvailable(ctx.db, ctx.workspaceId, { slug }) })
  const id = yield* wikiWriteUuid
  const now = currentEpochSeconds()
  const meta = parseWikiFrontmatter(content)

  yield* insertWikiPage(ctx, { content, id, meta, now, parentId, projectId, slug, title })
  yield* finalizeWikiPageCreate(ctx, { id, meta, parentId, slug, title })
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
