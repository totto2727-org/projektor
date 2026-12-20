import { Schema } from 'effect'

import { REVIEW_STATUSES } from '#contracts/review-targets.ts'

import { NonNegativeInt, structInOrder } from './common.ts'

const MAX_LINK_LABEL_LENGTH = 200

const ValidUrl = Schema.String.check(Schema.makeFilter((value) => (URL.canParse(value) ? undefined : 'Invalid URL')))
const LinkLabelText = Schema.String.check(Schema.isMaxLength(MAX_LINK_LABEL_LENGTH))
const TrimmedLinkLabel = Schema.Trim.pipe(Schema.decodeTo(LinkLabelText))

export const EntityTypeSchema = Schema.Literals(['issue', 'wiki_page'])

export const ListAttachmentsSchema = structInOrder([
  ['entityType', EntityTypeSchema],
  ['entityId', Schema.NonEmptyString],
])

const WikiRefAttachmentSchema = structInOrder([
  ['kind', Schema.Literal('wiki_ref')],
  ['entityType', EntityTypeSchema],
  ['entityId', Schema.NonEmptyString],
  ['wikiPageId', Schema.NonEmptyString],
])

const UrlAttachmentSchema = structInOrder([
  ['kind', Schema.Literal('url')],
  ['entityType', EntityTypeSchema],
  ['entityId', Schema.NonEmptyString],
  ['url', ValidUrl],
  ['label', Schema.optionalKey(TrimmedLinkLabel)],
])

export const CreateLinkAttachmentSchema = Schema.Union([WikiRefAttachmentSchema, UrlAttachmentSchema])

export const CreateLinkAttachmentMcpSchema = structInOrder([
  ['kind', Schema.Literals(['wiki_ref', 'url'])],
  ['entityType', EntityTypeSchema],
  ['entityId', Schema.NonEmptyString],
  ['wikiPageId', Schema.optionalKey(Schema.String.annotate({ description: "Required when kind is 'wiki_ref'" }))],
  ['url', Schema.optionalKey(Schema.String.annotate({ description: "Required when kind is 'url'" }))],
  ['label', Schema.optionalKey(Schema.String.annotate({ description: "Optional display label when kind is 'url'" }))],
])

export const RecordFileUploadSchema = structInOrder([
  ['entityType', EntityTypeSchema],
  ['entityId', Schema.NonEmptyString],
  ['filename', Schema.NonEmptyString],
  ['contentType', Schema.String],
  ['size', NonNegativeInt],
  ['r2Key', Schema.NonEmptyString],
])

export const GetAttachmentSchema = Schema.Struct({ id: Schema.NonEmptyString })

export const DeleteAttachmentSchema = Schema.Struct({ id: Schema.NonEmptyString })

const AttachmentReviewAction = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('set'), status: Schema.Literals(REVIEW_STATUSES) }),
  Schema.Struct({ kind: Schema.Literal('clear') }),
])

export const SetAttachmentReviewStatusSchema = structInOrder([
  ['issueId', Schema.NonEmptyString],
  ['attachmentId', Schema.NonEmptyString],
  ['action', AttachmentReviewAction],
])
