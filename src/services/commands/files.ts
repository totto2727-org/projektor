import { Effect, Option, Predicate, Schema } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { BYTES_PER_GIBIBYTE, BYTES_PER_MEBIBYTE, MAX_UPLOAD_SIZE } from '#contracts/file-limits.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { decodeEffectWith, decodeStrictEffectWith } from '#contracts/inputs/common.ts'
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
import { SQL_NULL, d1Commands, sqlNullable } from '#db/reylo.ts'
import * as attachmentData from '#services/files.ts'

import { assertIssueAccess, canWriteProject, requireProjectAccess, visibleProjectSqlFragment } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ForbiddenError, NotFoundError, PayloadTooLargeError, UnsupportedMediaTypeError } from './errors.ts'
import insertLinkAttachmentQuery from './sql/insert-link-attachment.sql'
import setAttachmentReviewStatusQuery from './sql/set-attachment-review-status.sql'
import type { ServiceCtx } from './types.ts'
import { readWikiPage } from './wiki-page-read.ts'

const requireAttachmentWrite = function requireAttachmentWrite(ctx: ServiceCtx): Effect.Effect<void, ForbiddenError> {
  return ctx.role === 'viewer' ? Effect.fail(new ForbiddenError('Insufficient permissions')) : Effect.void
}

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

const assertEntityWritable = Effect.fn('assertEntityWritable')(function* (
  ctx: ServiceCtx,
  entityType: 'issue' | 'wiki_page',
  entityId: string,
): Effect.fn.Return<void, ForbiddenError | NotFoundError> {
  const table = entityType === 'issue' ? 'issues' : 'wiki_pages'
  const row = yield* Effect.promise(async () =>
    ctx.db
      .prepare(`SELECT project_id FROM ${table} WHERE id = ? AND workspace_id = ?`)
      .bind(entityId, ctx.workspaceId)
      .first<{ project_id: string | null }>(),
  )

  if (!isNonEmptyText(row?.project_id)) {
    yield* requireAttachmentWrite(ctx)
    return
  }
  if (!canWriteProject(yield* requireProjectAccess(ctx, row.project_id))) {
    yield* Effect.fail(new ForbiddenError('Insufficient permissions'))
  }
})

type AttachmentDto = Omit<attachmentData.AttachmentMetadata, 'wikiPage'> & {
  wikiPage?: { id: string; title: string; url: string }
}

export const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export { MAX_UPLOAD_SIZE } from '#contracts/file-limits.ts'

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

const decodeListAttachments = Schema.decodeUnknownResult(ListAttachmentsSchema)
const decodeSetAttachmentReviewStatus = Schema.decodeUnknownResult(SetAttachmentReviewStatusSchema, {
  onExcessProperty: 'error',
})
const decodeCreateLinkAttachment = Schema.decodeUnknownResult(CreateLinkAttachmentSchema)
const decodeRecordFileUpload = Schema.decodeUnknownResult(RecordFileUploadSchema)
const decodeDeleteAttachment = Schema.decodeUnknownResult(DeleteAttachmentSchema)
const decodeGetAttachment = Schema.decodeUnknownResult(GetAttachmentSchema)

export const listAttachments = Effect.fn('listAttachments')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<AttachmentDto[], unknown> {
  const { entityType, entityId } = yield* decodeEffectWith(decodeListAttachments, input)

  const visibility = attachmentVisibility(ctx)
  const rows = yield* attachmentData.listAttachments(ctx.db, ctx.workspaceId, {
    entityType,
    entityId,
    ...visibility,
  })
  return rows.map((row) => toDto(row))
})

export const setAttachmentReviewStatus = Effect.fn('setAttachmentReviewStatus')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ ok: true }, unknown> {
  const { issueId, attachmentId, action } = yield* decodeStrictEffectWith(decodeSetAttachmentReviewStatus, input)
  yield* assertIssueAccess(ctx, issueId, 'edit')
  const updated = yield* d1Commands(ctx.db).run(setAttachmentReviewStatusQuery, {
    attachmentId,
    issueId,
    reviewStatus: action.kind === 'set' ? action.status : SQL_NULL,
    workspaceId: ctx.workspaceId,
  })
  if (!updated) {
    return yield* Effect.fail(new NotFoundError('Review target not found'))
  }
  return { ok: true }
}, Effect.uninterruptible)

const LINK_ATTACHMENT_SIZE_BYTES = 0

export const createLinkAttachment = Effect.fn('createLinkAttachment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ id: string; kind: 'wiki_ref' | 'url' }, unknown, SecureRandom.SecureRandom> {
  const data = yield* decodeEffectWith(decodeCreateLinkAttachment, input)

  yield* assertEntityWritable(ctx, data.entityType, data.entityId)

  if (data.kind === 'wiki_ref') {
    yield* readWikiPage(ctx, data.wikiPageId)
  }

  const id = yield* commandUuid
  const now = currentEpochSeconds()

  yield* d1Commands(ctx.db).run(insertLinkAttachmentQuery, {
    contentType: '',
    createdAt: now,
    createdById: ctx.userId,
    entityId: data.entityId,
    entityType: data.entityType,
    filename: data.kind === 'url' ? (data.label ?? '') : '',
    id,
    kind: data.kind,
    linkedWikiPageId: sqlNullable(data.kind === 'wiki_ref' ? data.wikiPageId : undefined),
    r2Key: '',
    size: LINK_ATTACHMENT_SIZE_BYTES,
    url: sqlNullable(data.kind === 'url' ? data.url : undefined),
    workspaceId: ctx.workspaceId,
  })

  return { id, kind: data.kind }
}, Effect.uninterruptible)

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

export const assertUploadAllowed = Effect.fn('assertUploadAllowed')(function* (
  ctx: ServiceCtx,
  params: Readonly<{ size: number; contentType: string; quotaBytes?: number }>,
): Effect.fn.Return<void, PayloadTooLargeError | UnsupportedMediaTypeError> {
  if (params.size > MAX_UPLOAD_SIZE) {
    yield* Effect.fail(new PayloadTooLargeError('File too large (max 50 MB)'))
    return
  }
  if (!params.contentType || !ALLOWED_UPLOAD_TYPES.has(params.contentType)) {
    yield* Effect.fail(new UnsupportedMediaTypeError('File type not allowed'))
    return
  }

  const quota = params.quotaBytes ?? DEFAULT_STORAGE_QUOTA_BYTES
  const bytesUsed = yield* Effect.promise(async () => workspaceStorageUsageBytes(ctx))
  if (bytesUsed + params.size > quota) {
    const quotaMb = Math.round(quota / BYTES_PER_MEBIBYTE)
    yield* Effect.fail(new PayloadTooLargeError(`Workspace storage quota exceeded (${quotaMb} MB)`))
  }
})

export const recordUpload = Effect.fn('recordUpload')(function* (
  ctx: ServiceCtx,
  input: unknown,
  quotaBytes = DEFAULT_STORAGE_QUOTA_BYTES,
): Effect.fn.Return<{ id: string }, unknown, SecureRandom.SecureRandom> {
  const { entityType, entityId, filename, contentType, size, r2Key } = yield* decodeEffectWith(
    decodeRecordFileUpload,
    input,
  )

  yield* assertEntityWritable(ctx, entityType, entityId)

  const id = yield* commandUuid
  const now = currentEpochSeconds()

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
    return yield* Effect.fail(
      new PayloadTooLargeError(`Workspace storage quota exceeded (${Math.round(quotaBytes / BYTES_PER_MEBIBYTE)} MB)`),
    )
  }

  return { id }
})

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
  yield* assertEntityWritable(ctx, entityType, entityId)
  yield* assertUploadAllowed(ctx, { size: file.size, contentType: file.type, quotaBytes })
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

export const deleteAttachment = Effect.fn('deleteAttachment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<{ r2Key: string }, unknown> {
  const { id } = yield* decodeEffectWith(decodeDeleteAttachment, input)

  const owner = ownerVisibleFilter(ctx)

  const row = yield* d1Commands(ctx.db).runDynamicFirst<{
    r2_key: string
    entity_type: 'issue' | 'wiki_page'
    entity_id: string
  }>({
    params: [id, ctx.workspaceId, ...(owner ? owner.params : [])],
    sql: `SELECT a.r2_key, a.entity_type, a.entity_id FROM attachments a
	     WHERE a.id = ? AND a.workspace_id = ? ${owner ? `AND ${owner.sql}` : ''}`,
  })

  if (!row) {
    return yield* Effect.fail(new NotFoundError('Not found'))
  }
  yield* assertEntityWritable(ctx, row.entity_type, row.entity_id)
  if (row.r2_key) {
    yield* Effect.promise(async () => ctx.r2.delete(row.r2_key))
  }

  yield* Effect.promise(async () =>
    ctx.db.prepare('DELETE FROM attachments WHERE id = ? AND workspace_id = ?').bind(id, ctx.workspaceId).run(),
  )

  return { r2Key: row.r2_key }
}, Effect.uninterruptible)

export const deleteStoredAttachment = function deleteStoredAttachment(
  ctx: ServiceCtx,
  id: string,
): Effect.Effect<void, unknown> {
  return Effect.asVoid(deleteAttachment(ctx, { id }))
}

export const getAttachment = Effect.fn('getAttachment')(function* (
  ctx: ServiceCtx,
  input: unknown,
): Effect.fn.Return<AttachmentDto, unknown> {
  const { id } = yield* decodeEffectWith(decodeGetAttachment, input)

  const visibility = attachmentVisibility(ctx)
  const row = yield* attachmentData.findAttachment(ctx.db, ctx.workspaceId, { id, ...visibility })

  if (Option.isNone(row)) {
    return yield* Effect.fail(new NotFoundError('Not found'))
  }
  return toDto(row.value)
})
