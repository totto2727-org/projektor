import { Schema } from 'effect'

import { BooleanSchema, NumberSchema, Ok, StringSchema, array } from './api-result-codecs.ts'
import { extendStructInOrder, structInOrder } from './ordered-schema.ts'
import { WikiFreshnessSchema } from './wiki-freshness.ts'

const OptionalString = Schema.optional(StringSchema)
const OptionalNumber = Schema.optional(NumberSchema)
const Freshness = Schema.optional(WikiFreshnessSchema)

const WikiMetadataFields = {
  type: OptionalString,
  tags: array(StringSchema),
  status: OptionalString,
  verified_at: OptionalNumber,
  verified_by: OptionalString,
  owners: array(StringSchema),
  verify_interval: OptionalNumber,
  is_template: BooleanSchema,
}

const WikiIdentityFields = { id: StringSchema, slug: StringSchema, title: StringSchema, project_id: OptionalString }

const WikiSummaryFields = {
  ...WikiIdentityFields,
  parent_id: OptionalString,
  updated_at: NumberSchema,
  ...WikiMetadataFields,
}

const WikiSummary = Schema.Struct({ ...WikiSummaryFields, url: StringSchema })

const WikiPage = extendStructInOrder(WikiSummaryFields, [
  ['content', StringSchema],
  ['version', Schema.optional(NumberSchema)],
  ['revisionId', OptionalString],
  ['url', StringSchema],
  ['freshness', Freshness],
])

const WikiRevisionFields = {
  id: StringSchema,
  title: StringSchema,
  summary: OptionalString,
  author_id: StringSchema,
  created_at: NumberSchema,
}

type WikiTreeNode = Readonly<{
  id: string
  slug: string
  title: string
  url: string
  type?: string
  children: WikiTreeNode[]
}>

const WikiTreeNodeCodec: Schema.Codec<WikiTreeNode> = Schema.suspend(() =>
  structInOrder([
    ['id', StringSchema],
    ['slug', StringSchema],
    ['title', StringSchema],
    ['url', StringSchema],
    ['type', OptionalString],
    ['children', array(WikiTreeNodeCodec)],
  ]),
)

const WikiDraft = structInOrder([
  ['title', StringSchema],
  ['content', StringSchema],
  ['baseRevisionId', OptionalString],
  ['updatedAt', NumberSchema],
])
const WikiDraftLookup = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('found'), draft: WikiDraft }),
  Schema.Struct({ kind: Schema.Literal('missing') }),
])

const WikiChange = structInOrder([
  ['id', StringSchema],
  ['action', Schema.Literals(['created', 'updated', 'deleted'])],
  ['pageId', StringSchema],
  ['slug', OptionalString],
  ['title', OptionalString],
  ['projectId', OptionalString],
  ['actorId', OptionalString],
  ['createdAt', NumberSchema],
  ['deletedPageIds', Schema.optional(array(StringSchema))],
  ['deletedPageIdsTruncated', BooleanSchema],
])

export const wikiResults = [
  ['apiListWikiPages', array(WikiSummary)],
  [
    'apiSearchWiki',
    array(
      extendStructInOrder(WikiIdentityFields, [
        ['type', OptionalString],
        ['tags', array(StringSchema)],
        ['status', OptionalString],
        ['verified_at', OptionalNumber],
        ['verified_by', OptionalString],
        ['owners', array(StringSchema)],
        ['verify_interval', OptionalNumber],
        ['excerpt', StringSchema],
        ['rank', NumberSchema],
        ['freshness', Freshness],
      ]),
    ),
  ],
  ['apiGetWikiPage', WikiPage],
  [
    'apiGetWikiBacklinks',
    array(
      structInOrder([
        ['linkId', StringSchema],
        ['pageId', StringSchema],
        ['slug', StringSchema],
        ['title', StringSchema],
        ['url', StringSchema],
        ['snippet', OptionalString],
      ]),
    ),
  ],
  [
    'apiCreateWikiPage',
    structInOrder([
      ['id', StringSchema],
      ['slug', StringSchema],
      ['projectId', OptionalString],
      ['url', StringSchema],
      ['type', OptionalString],
      ['tags', array(StringSchema)],
      ['status', OptionalString],
      ['verifiedAt', OptionalNumber],
      ['verifiedBy', OptionalString],
      ['owners', array(StringSchema)],
      ['verifyInterval', OptionalNumber],
      ['isTemplate', BooleanSchema],
    ]),
  ],
  ['apiUpdateWikiPage', Schema.Struct({ ok: BooleanSchema, url: StringSchema })],
  [
    'apiVerifyWikiPage',
    structInOrder([
      ['ok', BooleanSchema],
      ['verifiedAt', OptionalNumber],
      ['verifiedBy', OptionalString],
      ['url', StringSchema],
      ['freshness', Freshness],
    ]),
  ],
  [
    'apiListStaleWikiPages',
    array(
      extendStructInOrder(WikiIdentityFields, [
        ['status', OptionalString],
        ['verified_at', OptionalNumber],
        ['verified_by', OptionalString],
        ['verify_interval', OptionalNumber],
        ['updated_at', NumberSchema],
        ['url', StringSchema],
        ['freshness', Freshness],
      ]),
    ),
  ],
  ['apiPatchWikiPage', Schema.Struct({ ok: BooleanSchema, url: StringSchema })],
  ['apiListWikiTemplates', array(Schema.Struct({ ...WikiIdentityFields, type: OptionalString, url: StringSchema }))],
  [
    'apiDeleteWikiPage',
    structInOrder([
      ['ok', BooleanSchema],
      ['deletedCount', NumberSchema],
      ['linkedByCount', NumberSchema],
    ]),
  ],
  [
    'apiUndeleteWikiPage',
    structInOrder([
      ['ok', BooleanSchema],
      ['id', StringSchema],
      ['slug', StringSchema],
      ['url', StringSchema],
      ['restoredCount', NumberSchema],
    ]),
  ],
  [
    'apiListWikiTrash',
    array(
      extendStructInOrder(WikiIdentityFields, [
        ['parent_id', OptionalString],
        ['deleted_at', OptionalNumber],
        ['purgeAfter', NumberSchema],
      ]),
    ),
  ],
  ['apiGetWikiTree', array(WikiTreeNodeCodec)],
  ['apiListWikiRevisions', array(Schema.Struct({ ...WikiRevisionFields, author_name: OptionalString }))],
  ['apiGetWikiRevision', Schema.Struct({ ...WikiRevisionFields, content: StringSchema })],
  [
    'apiGetWikiRevisionDiff',
    structInOrder([
      ['from', StringSchema],
      ['to', StringSchema],
      ['diff', StringSchema],
    ]),
  ],
  ['apiGetWikiDraft', WikiDraftLookup],
  ['apiSaveWikiDraft', Schema.Struct({ ok: BooleanSchema, pageId: StringSchema, updatedAt: NumberSchema })],
  ['apiDiscardWikiDraft', Ok],
  [
    'apiWatchWikiPage',
    Schema.Struct({
      ok: BooleanSchema,
      pageId: StringSchema,
      subtree: BooleanSchema,
      url: StringSchema,
    }),
  ],
  ['apiUnwatchWikiPage', Ok],
  [
    'apiListWikiWatches',
    array(
      structInOrder([
        ['id', StringSchema],
        ['pageId', StringSchema],
        ['subtree', BooleanSchema],
        ['createdAt', NumberSchema],
        ['slug', StringSchema],
        ['title', StringSchema],
        ['url', StringSchema],
      ]),
    ),
  ],
  [
    'apiListWikiNotifications',
    array(
      structInOrder([
        ['id', StringSchema],
        ['pageId', OptionalString],
        ['slug', StringSchema],
        ['title', StringSchema],
        ['action', StringSchema],
        ['actorId', OptionalString],
        ['summary', OptionalString],
        ['createdAt', NumberSchema],
        ['readAt', OptionalNumber],
        ['url', StringSchema],
      ]),
    ),
  ],
  ['apiMarkWikiNotificationsRead', Ok],
  ['apiListWikiChanges', Schema.Struct({ changes: array(WikiChange), nextSince: NumberSchema })],
] as const
