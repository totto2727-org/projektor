import { sql } from 'drizzle-orm'
import { Array, Effect, Option, Predicate, identity } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import { BYTES_PER_GIBIBYTE, BYTES_PER_MEBIBYTE, MAX_UPLOAD_SIZE } from '#contracts/file-limits.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import {
  CreateLinkAttachmentSchema,
  DeleteAttachmentSchema,
  GetAttachmentSchema,
  ListAttachmentsSchema,
  RecordFileUploadSchema,
  SetAttachmentReviewStatusSchema,
} from '#contracts/inputs/files.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds } from '#contracts/time.ts'
import { wikiPagePath } from '#contracts/urls.ts'
import { drizzle, schema } from '#db'
import * as attachmentData from '#services/files.ts'

import { assertIssueAccess, canWriteProject, requireProjectAccess, visibleProjectSqlFragment } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import {
  ForbiddenError,
  NotFoundError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationError,
} from './errors.ts'
import type { ServiceCtx } from './types.ts'
import { readWikiPage } from './wiki-page-read.ts'

/*
 * PROJ-425: attachments never checked ctx.role at all — a viewer could create/delete
 * them. Mirrors comments.ts's flat viewer guard rather than wiki.ts's per-project
 * requireWikiWrite: attachment entityIds aren't required to reference an existing
 * issue/wiki page row (they're free-floating metadata keyed by entity_type/entity_id),
 * so resolving a project to check per-project role isn't possible in general.
 */
const requireAttachmentWrite = function requireAttachmentWrite(ctx: ServiceCtx): void {
  if (ctx.role === 'viewer') {
    throw new ForbiddenError('Insufficient permissions')
  }
}

/*
 * PROJ-639: nothing resolved an attachment to the project it hangs off, so project
 * visibility was never consulted on any attachment path. Workspace membership alone got
 * you the filename, size and *bytes* of every attachment in the workspace, including
 * those on issues and wiki pages in projects you hold no grant on.
 *
 * entity_id is deliberately not a foreign key (see requireAttachmentWrite), so it can
 * reference a row that does not exist. The guard is therefore "no resolvable owning row
 * is invisible" rather than "the owning row is visible": an unresolvable entity_id has no
 * project and so nothing to authorise, and stays workspace-scoped exactly as before.
 * Inverting that — requiring a visible owner — would make every free-floating attachment
 * vanish from its own uploader's view. Wiki pages with a null project_id are
 * workspace-level and visible to every member.
 *
 * Queries applying this must alias `attachments` as `a`. Returns no filter for workspace
 * owner/admin, who see every project.
 */
const ownerVisibleFilter = function ownerVisibleFilter(
  ctx: ServiceCtx,
): { sql: string; params: unknown[] } | undefined {
  const issue = visibleProjectSqlFragment(ctx, 'i.project_id')
  const page = visibleProjectSqlFragment(ctx, 'p.project_id')
  if (!issue || !page) {
    return undefined
  }
  return fieldsInOrder([
    [
      'sql',
      `NOT EXISTS (SELECT 1 FROM issues i
		        WHERE a.entity_type = 'issue' AND i.id = a.entity_id AND NOT ${issue.sql})
		      AND NOT EXISTS (SELECT 1 FROM wiki_pages p
		        WHERE a.entity_type = 'wiki_page' AND p.id = a.entity_id
		          AND p.project_id IS NOT NULL AND NOT ${page.sql})`,
    ],
    ['params', [...issue.params, ...page.params] satisfies unknown[]],
  ])
}

const attachmentVisibility = function attachmentVisibility(ctx: ServiceCtx): attachmentData.AttachmentQueryOptions {
  return {
    linkedWikiVisibility: visibleProjectSqlFragment(ctx, 'w.project_id'),
    ownerVisibility: ownerVisibleFilter(ctx),
  }
}

/**
 * Read-side twin of `ownerVisibleFilter` for the write paths, which are keyed by
 * (entityType, entityId) rather than by attachment id. Resolves the owning row's project
 * and requires the caller both to see it and to hold write rights inside it — planting an
 * attachment on an issue in a project you were never granted is the write-side half of
 * the same hole. An entity_id that resolves to nothing is left to the flat
 * `requireAttachmentWrite` guard, for the reason given above.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {'issue' | 'wiki_page'} entityType The kind of row that owns the attachment.
 * @param {string} entityId The ID of the attachment's owning row.
 */
const assertEntityWritable = async function assertEntityWritable(
  ctx: ServiceCtx,
  entityType: 'issue' | 'wiki_page',
  entityId: string,
): Promise<void> {
  const table = entityType === 'issue' ? 'issues' : 'wiki_pages'
  const row = await ctx.db
    .prepare(`SELECT project_id FROM ${table} WHERE id = ? AND workspace_id = ?`)
    .bind(entityId, ctx.workspaceId)
    .first<{ project_id: string | null }>()

  if (!isNonEmptyText(row?.project_id)) {
    requireAttachmentWrite(ctx)
    return
  }
  if (!canWriteProject(await requireProjectAccess(ctx, row.project_id))) {
    throw new ForbiddenError('Insufficient permissions')
  }
}

type AttachmentDto = Omit<attachmentData.AttachmentMetadata, 'wikiPage'> & {
  wikiPage?: { id: string; title: string; url: string }
}

// Only these types may render inline in the browser; everything else forces download.
// SVG is intentionally excluded (script execution risk).
export const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export { MAX_UPLOAD_SIZE } from '#contracts/file-limits.ts'

/*
 * File.type is supplied by the client and can be spoofed; this allowlist prevents accidental
 * or casual abuse but is not a hard security boundary on its own.
 */
const ALLOWED_UPLOAD_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/zip',
  'application/json',
])

const toDto = function toDto({ wikiPage, ...metadata }: attachmentData.AttachmentMetadata): AttachmentDto {
  return Predicate.isNullish(wikiPage)
    ? metadata
    : { ...metadata, wikiPage: { id: wikiPage.id, title: wikiPage.title, url: wikiPagePath(wikiPage.slug) } }
}

export const listAttachments = Effect.fn('listAttachments')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<AttachmentDto[], unknown> {
  const parsed = ListAttachmentsSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { entityType, entityId } = parsed.data

  /*
   * PROJ-311/PROJ-407: only join in wiki page details the caller is actually allowed to
   * see (workspace-level pages, or project-scoped pages they have a grant on). A row
   * referencing a page outside the caller's visibility joins to nothing, same as a
   * deleted page — the row still lists as an unavailable wiki_ref rather than leaking
   * the restricted page's title.
   */
  const visibility = attachmentVisibility(ctx)
  const rows = yield* attachmentData.listAttachments(ctx.db, ctx.workspaceId, {
    entityType,
    entityId,
    ...visibility,
  })
  return rows.map((row) => toDto(row))
})

/**
 * Review selection requires a real writable issue in an active project, unlike legacy free-floating attachments.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} input The issue ID, attachment ID and explicit review action.
 * @returns {Effect.Effect<{ok: true}, unknown>} A success marker after updating the attachment.
 */
export const setAttachmentReviewStatus = Effect.fn('setAttachmentReviewStatus')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: true }, unknown> {
  const parsed = SetAttachmentReviewStatusSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }
  const { issueId, attachmentId, action } = parsed.data
  yield* Effect.tryPromise({ catch: identity, try: async () => assertIssueAccess(ctx, issueId, 'edit') })
  const status = action.kind === 'set' ? action.status : sql`NULL`
  const updated = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      drizzle(ctx.db).all<{ id: string }>(sql`UPDATE attachments SET review_status = ${status}
    WHERE id = ${attachmentId} AND workspace_id = ${ctx.workspaceId} AND entity_type = 'issue' AND entity_id = ${issueId}
      AND kind IN ('file', 'url')
      AND EXISTS (SELECT 1 FROM issues i INNER JOIN projects p ON p.id = i.project_id
        AND p.workspace_id = i.workspace_id
        WHERE i.id = attachments.entity_id AND i.workspace_id = attachments.workspace_id
          AND p.archived_at IS NULL)
    RETURNING id`),
  })
  if (Array.isArrayEmpty(updated)) {
    return yield* Effect.fail(new NotFoundError('Review target not found'))
  }
  return { ok: true }
}, Effect.uninterruptible)

const LINK_ATTACHMENT_SIZE_BYTES = 0

export const createLinkAttachment = Effect.fn('createLinkAttachment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ id: string; kind: 'wiki_ref' | 'url' }, unknown, SecureRandom.SecureRandom> {
  const parsed = CreateLinkAttachmentSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { data } = parsed

  yield* Effect.promise(async () => assertEntityWritable(ctx, data.entityType, data.entityId))

  if (data.kind === 'wiki_ref') {
    /*
     * PROJ-311: readWikiPage enforces project-grant visibility, not just existence —
     * a page in a project the caller can't see 404s the same as a nonexistent one.
     */
    yield* readWikiPage(ctx, data.wikiPageId)
  }

  const id = yield* commandUuid
  const now = currentEpochSeconds()

  const orm = drizzle(ctx.db, { schema })
  yield* Effect.promise(async () =>
    orm
      .insert(schema.attachments)
      .values(
        fieldsInOrder([
          ['id', id],
          ['workspaceId', ctx.workspaceId],
          ['kind', data.kind],
          ['r2Key', ''],
          ['filename', data.kind === 'url' ? (data.label ?? '') : ''],
          ['contentType', ''],
          ['size', LINK_ATTACHMENT_SIZE_BYTES],
          ['url', data.kind === 'url' ? data.url : undefined],
          ['linkedWikiPageId', data.kind === 'wiki_ref' ? data.wikiPageId : undefined],
          ['entityType', data.entityType],
          ['entityId', data.entityId],
          ['createdById', ctx.userId],
          ['createdAt', now],
        ]),
      )
      .run(),
  )

  return { id, kind: data.kind }
}, Effect.uninterruptible)

/*
 * Resolve the per-workspace storage quota from env (STORAGE_QUOTA_BYTES), falling
 * back to the default for unset/invalid/non-positive values.
 */
// 1 GiB per workspace
const DEFAULT_STORAGE_QUOTA_BYTES = BYTES_PER_GIBIBYTE
const EXCLUSIVE_STORAGE_QUOTA_LOWER_BOUND_BYTES = 0
const EMPTY_STORAGE_USAGE_BYTES = 0

export const storageQuotaBytes = function storageQuotaBytes(env: Readonly<{ STORAGE_QUOTA_BYTES?: string }>): number {
  const quota = Number(env.STORAGE_QUOTA_BYTES)
  return Number.isFinite(quota) && quota > EXCLUSIVE_STORAGE_QUOTA_LOWER_BOUND_BYTES
    ? quota
    : DEFAULT_STORAGE_QUOTA_BYTES
}

const workspaceStorageUsageBytes = async function workspaceStorageUsageBytes(ctx: ServiceCtx): Promise<number> {
  const row = await ctx.db
    .prepare('SELECT COALESCE(SUM(size), 0) AS total FROM attachments WHERE workspace_id = ?')
    .bind(ctx.workspaceId)
    .first<{ total: number }>()
  return row?.total ?? EMPTY_STORAGE_USAGE_BYTES
}

/**
 * Validates size/type/quota for a would-be upload; throws the matching typed error.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {Readonly<{size: number, contentType: string, quotaBytes?: number}>} params The file size, media type and optional byte quota.
 */
export const assertUploadAllowed = async function assertUploadAllowed(
  ctx: ServiceCtx,
  params: Readonly<{ size: number; contentType: string; quotaBytes?: number }>,
): Promise<void> {
  if (params.size > MAX_UPLOAD_SIZE) {
    throw new PayloadTooLargeError('File too large (max 50 MB)')
  }
  if (!params.contentType || !ALLOWED_UPLOAD_TYPES.has(params.contentType)) {
    throw new UnsupportedMediaTypeError('File type not allowed')
  }

  const quota = params.quotaBytes ?? DEFAULT_STORAGE_QUOTA_BYTES
  const bytesUsed = await workspaceStorageUsageBytes(ctx)
  if (bytesUsed + params.size > quota) {
    const quotaMb = Math.round(quota / BYTES_PER_MEBIBYTE)
    throw new PayloadTooLargeError(`Workspace storage quota exceeded (${quotaMb} MB)`)
  }
}

/**
 * Records metadata for a file already written to R2 by the shared upload command.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} input The metadata of the file already stored in R2.
 * @param {number} [quotaBytes] The quota to enforce on the final database write.
 * @returns {Promise<{id: string}>} The recorded attachment ID.
 */
export const recordUpload = Effect.fn('recordUpload')(function* (
  ctx: ServiceCtx,
  input: unknown,
  quotaBytes = DEFAULT_STORAGE_QUOTA_BYTES,
): Effect.fn.Return<{ id: string }, unknown, SecureRandom.SecureRandom> {
  const parsed = RecordFileUploadSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }
  const { entityType, entityId, filename, contentType, size, r2Key } = parsed.data

  yield* Effect.promise(async () => assertEntityWritable(ctx, entityType, entityId))

  const id = yield* commandUuid
  const now = currentEpochSeconds()

  // This final write, not the advisory preflight, serializes concurrent quota decisions.
  // A losing upload is compensated by uploadStoredAttachment before its error escapes.
  const recorded = yield* Effect.promise(async () =>
    ctx.db
      .prepare(
        `INSERT INTO attachments
	       (id, workspace_id, r2_key, filename, content_type, size, entity_type, entity_id, created_by_id, created_at)
	     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE (SELECT COALESCE(SUM(size), 0) FROM attachments WHERE workspace_id = ?) + ? <= ?
         RETURNING id`,
      )
      .bind(
        id,
        ctx.workspaceId,
        r2Key,
        filename,
        contentType,
        size,
        entityType,
        entityId,
        ctx.userId,
        now,
        ctx.workspaceId,
        size,
        quotaBytes,
      )
      .first<{ id: string }>(),
  )
  if (!recorded) {
    throw new PayloadTooLargeError(
      `Workspace storage quota exceeded (${Math.round(quotaBytes / BYTES_PER_MEBIBYTE)} MB)`,
    )
  }

  return { id }
})

/**
 * The shared command owns R2 bytes and compensates if metadata recording fails.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {Readonly<{file: File, entityType: 'issue' | 'wiki_page', entityId: string}>} input The file and its owning entity.
 * @param {number} [quotaBytes] The workspace's configured storage quota in bytes.
 * @returns {Promise<{id: string, filename: string, contentType: string, size: number}>} The saved file's public metadata.
 */
export const uploadStoredAttachment = Effect.fn('uploadStoredAttachment')(function* (
  ctx: ServiceCtx,
  input: Readonly<{ file: File; entityType: 'issue' | 'wiki_page'; entityId: string }>,
  quotaBytes?: number,
): Effect.fn.Return<
  { id: string; filename: string; contentType: string; size: number },
  unknown,
  SecureRandom.SecureRandom
> {
  const { file, entityType, entityId } = input
  yield* Effect.promise(async () => assertEntityWritable(ctx, entityType, entityId))
  yield* Effect.promise(async () => assertUploadAllowed(ctx, { size: file.size, contentType: file.type, quotaBytes }))
  const contentType = file.type || 'application/octet-stream'
  const r2Key = `${ctx.workspaceId}/${yield* commandUuid}`
  yield* Effect.promise(async () => ctx.r2.put(r2Key, file.stream(), { httpMetadata: { contentType } }))
  return yield* Effect.gen(function* () {
    const { id } = yield* recordUpload(
      ctx,
      {
        entityType,
        entityId,
        filename: file.name,
        contentType,
        size: file.size,
        r2Key,
      },
      quotaBytes,
    )
    return fieldsInOrder([
      ['id', id],
      ['filename', file.name],
      ['contentType', contentType],
      ['size', file.size],
    ])
  }).pipe(
    Effect.onError(() =>
      Effect.promise(async () => {
        try {
          await ctx.r2.delete(r2Key)
        } catch (cleanupError) {
          hostDiagnostics.error('uploadStoredAttachment: compensation failed', { r2Key, cleanupError })
        }
      }),
    ),
  )
}, Effect.uninterruptible)

/**
 * Authorized metadata used by the shared R2 download command.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} id The attachment ID in the caller's workspace.
 * @returns {Promise<{r2Key: string, filename: string, contentType: string}>} The authorized storage key and response metadata.
 */
export const getAttachmentForDownload = async function getAttachmentForDownload(
  ctx: ServiceCtx,
  id: string,
): Promise<{ r2Key: string; filename: string; contentType: string }> {
  const owner = ownerVisibleFilter(ctx)

  const row = await ctx.db
    .prepare(
      `SELECT a.r2_key, a.filename, a.content_type FROM attachments a
	     WHERE a.id = ? AND a.workspace_id = ? ${owner ? `AND ${owner.sql}` : ''}`,
    )
    .bind(id, ctx.workspaceId, ...(owner ? owner.params : []))
    .first<{ r2_key: string; filename: string; content_type: string }>()

  if (!row) {
    throw new NotFoundError('Not found')
  }
  return fieldsInOrder([
    ['r2Key', row.r2_key],
    ['filename', row.filename],
    ['contentType', row.content_type],
  ])
}

/**
 * Fully consume the object so callers do not retain an R2 handle across response delivery.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} id The attachment ID in the caller's workspace.
 * @returns {Promise<{body: ArrayBuffer, filename: string, contentType: string} | null>} The file bytes and metadata, or null when the stored object is missing.
 */
export const getStoredAttachment = async function getStoredAttachment(
  ctx: ServiceCtx,
  id: string,
): Promise<{ body: ArrayBuffer; filename: string; contentType: string } | null> {
  const metadata = await getAttachmentForDownload(ctx, id)
  const object = await ctx.r2.get(metadata.r2Key)
  if (!object) {
    return object
  }
  return fieldsInOrder([
    ['body', await object.arrayBuffer()],
    ['filename', metadata.filename],
    ['contentType', metadata.contentType],
  ])
}

/**
 * Deletes bytes before metadata so a storage failure retains the authorized retry key.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} input The request containing the attachment ID.
 * @returns {Effect.Effect<{r2Key: string}, unknown>} The storage key from the deleted attachment metadata.
 */
export const deleteAttachment = Effect.fn('deleteAttachment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ r2Key: string }, unknown> {
  const parsed = DeleteAttachmentSchema.safeParse(input)
  if (!parsed.success) {
    return yield* Effect.fail(new ValidationError(flattenError(parsed.error)))
  }

  const owner = ownerVisibleFilter(ctx)

  const row = yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      ctx.db
        .prepare(
          `SELECT a.r2_key, a.entity_type, a.entity_id FROM attachments a
	     WHERE a.id = ? AND a.workspace_id = ? ${owner ? `AND ${owner.sql}` : ''}`,
        )
        .bind(parsed.data.id, ctx.workspaceId, ...(owner ? owner.params : []))
        .first<{ r2_key: string; entity_type: 'issue' | 'wiki_page'; entity_id: string }>(),
  })

  if (!row) {
    return yield* Effect.fail(new NotFoundError('Not found'))
  }
  yield* Effect.tryPromise({
    catch: identity,
    try: async () => assertEntityWritable(ctx, row.entity_type, row.entity_id),
  })
  if (row.r2_key) {
    yield* Effect.tryPromise({ catch: identity, try: async () => ctx.r2.delete(row.r2_key) })
  }

  yield* Effect.tryPromise({
    catch: identity,
    try: async () =>
      ctx.db
        .prepare('DELETE FROM attachments WHERE id = ? AND workspace_id = ?')
        .bind(parsed.data.id, ctx.workspaceId)
        .run(),
  })

  return { r2Key: row.r2_key }
}, Effect.uninterruptible)

/**
 * The shared deletion owns both storage and metadata cleanup.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {string} id The attachment ID in the caller's workspace.
 * @returns {Effect.Effect<void, unknown>} Completes once storage and metadata are removed.
 */
export const deleteStoredAttachment = function deleteStoredAttachment(
  ctx: ServiceCtx,
  id: string,
): Effect.Effect<void, unknown> {
  return Effect.asVoid(deleteAttachment(ctx, { id }))
}

/**
 * Attachment metadata in the same shape `listAttachments` returns, for the MCP get_attachment tool.
 *
 * @param {ServiceCtx} ctx The caller and workspace database.
 * @param {unknown} input The request containing the attachment ID.
 * @returns {Promise<AttachmentDto>} The visible attachment's metadata.
 */
export const getAttachment = Effect.fn('getAttachment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<AttachmentDto, unknown> {
  const parsed = GetAttachmentSchema.safeParse(input)
  if (!parsed.success) {
    throw new ValidationError(flattenError(parsed.error))
  }

  const visibility = attachmentVisibility(ctx)
  const row = yield* attachmentData.findAttachment(ctx.db, ctx.workspaceId, { id: parsed.data.id, ...visibility })

  if (Option.isNone(row)) {
    throw new NotFoundError('Not found')
  }
  return toDto(row.value)
})
