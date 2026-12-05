import { z } from 'zod'

import { REVIEW_STATUSES } from '#contracts/review-targets.ts'

import { objectInOrder } from './common.ts'

const MAX_LINK_LABEL_LENGTH = 200

export const EntityTypeSchema = z.enum(['issue', 'wiki_page'])

export const ListAttachmentsSchema = objectInOrder([
  ['entityType', EntityTypeSchema],
  ['entityId', z.string().nonempty()],
])

export const CreateLinkAttachmentSchema = z.discriminatedUnion('kind', [
  objectInOrder([
    ['kind', z.literal('wiki_ref')],
    ['entityType', EntityTypeSchema],
    ['entityId', z.string().nonempty()],
    ['wikiPageId', z.string().nonempty()],
  ]),
  objectInOrder([
    ['kind', z.literal('url')],
    ['entityType', EntityTypeSchema],
    ['entityId', z.string().nonempty()],
    ['url', z.url()],
    ['label', z.string().trim().max(MAX_LINK_LABEL_LENGTH).optional()],
  ]),
])

export const RecordFileUploadSchema = objectInOrder([
  ['entityType', EntityTypeSchema],
  ['entityId', z.string().nonempty()],
  ['filename', z.string().nonempty()],
  ['contentType', z.string()],
  ['size', z.number().int().nonnegative()],
  ['r2Key', z.string().nonempty()],
])

export const GetAttachmentSchema = z.object({ id: z.string().nonempty() })

export const DeleteAttachmentSchema = z.object({ id: z.string().nonempty() })

const AttachmentReviewAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('set'), status: z.enum(REVIEW_STATUSES) }),
  z.strictObject({ kind: z.literal('clear') }),
])

export const SetAttachmentReviewStatusSchema = objectInOrder([
  ['issueId', z.string().nonempty()],
  ['attachmentId', z.string().nonempty()],
  ['action', AttachmentReviewAction],
])
