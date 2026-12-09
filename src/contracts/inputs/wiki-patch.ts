import { Array, Schema } from 'effect'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { MAX_PAGE_CONTENT_LENGTH, MAX_WIKI_TAG_COUNT, MAX_WIKI_TYPE_LENGTH } from '#contracts/wiki-limits.ts'

import { PositiveInt, structInOrder } from './common.ts'

const MAX_REVISION_SUMMARY_LENGTH = 2000
const MAX_TAG_LENGTH = 50
const MAX_VERIFIER_LENGTH = 200
const MAX_OWNER_LENGTH = 200
const MAX_OWNER_COUNT = 50
const MAX_VERIFY_INTERVAL_DAYS = 3650
const MAX_PATCH_HEADING_LENGTH = 500

export const RevisionSummary = Schema.String.check(Schema.isMaxLength(MAX_REVISION_SUMMARY_LENGTH))
export const WikiType = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_WIKI_TYPE_LENGTH))
export const WikiStatus = Schema.Literals(['draft', 'current', 'stale', 'deprecated'])
const WikiTag = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_TAG_LENGTH))
export const WikiTags = Schema.Array(WikiTag).check(Schema.isMaxLength(MAX_WIKI_TAG_COUNT))
export const WikiVerifier = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_VERIFIER_LENGTH))
const WikiOwner = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_OWNER_LENGTH))
export const WikiOwners = Schema.Array(WikiOwner).check(Schema.isMaxLength(MAX_OWNER_COUNT))
export const VerifyIntervalDays = PositiveInt.check(Schema.isLessThanOrEqualTo(MAX_VERIFY_INTERVAL_DAYS))

export const NoRevisionSchema = Schema.Struct({ kind: Schema.Literal('no-revision') })
export const PageRevisionSchema = Schema.Union([
  NoRevisionSchema,
  Schema.Struct({ kind: Schema.Literal('matches'), revisionId: Schema.NonEmptyString }),
])

const PatchBaseFields = {
  baseRevision: PageRevisionSchema,
  summary: Schema.optionalKey(RevisionSummary),
}

const WikiFrontmatterPatchValuesSchema = structInOrder([
  ['type', Schema.optionalKey(WikiType)],
  ['tags', Schema.optionalKey(WikiTags)],
  ['status', Schema.optionalKey(WikiStatus)],
  ['verified_at', Schema.optionalKey(Schema.Union([Schema.Finite, Schema.String]))],
  ['verified_by', Schema.optionalKey(WikiVerifier)],
  ['owners', Schema.optionalKey(WikiOwners)],
  ['verify_interval', Schema.optionalKey(VerifyIntervalDays)],
  ['template', Schema.optionalKey(Schema.Boolean)],
])

const FRONTMATTER_FIELDS = [
  'type',
  'tags',
  'status',
  'verified_at',
  'verified_by',
  'owners',
  'verify_interval',
  'template',
] as const

const FrontmatterFieldSchema = Schema.Literals(FRONTMATTER_FIELDS)
const RemoveFrontmatterFields = Schema.Array(FrontmatterFieldSchema).check(
  Schema.isMaxLength(FRONTMATTER_FIELDS.length),
)
const PatchHeading = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_PATCH_HEADING_LENGTH))
const PatchNonEmptyText = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_PAGE_CONTENT_LENGTH))
const PatchText = Schema.String.check(Schema.isMaxLength(MAX_PAGE_CONTENT_LENGTH))

const AppendSectionFields = fieldsInOrder([
  ['op', Schema.Literal('append_to_section')],
  ['heading', PatchHeading],
  ['text', PatchNonEmptyText],
])

const ReplaceSectionFields = fieldsInOrder([
  ['op', Schema.Literal('replace_section')],
  ['heading', PatchHeading],
  ['text', PatchText],
])

const InsertAfterHeadingFields = fieldsInOrder([
  ['op', Schema.Literal('insert_after_heading')],
  ['heading', PatchHeading],
  ['text', PatchNonEmptyText],
])

const PatchWikiPageUnion = Schema.Union([
  Schema.Struct({ ...AppendSectionFields, ...PatchBaseFields }),
  Schema.Struct({ ...ReplaceSectionFields, ...PatchBaseFields }),
  Schema.Struct({ ...InsertAfterHeadingFields, ...PatchBaseFields }),
  Schema.Struct({
    op: Schema.Literal('append_to_page'),
    text: PatchNonEmptyText,
    ...PatchBaseFields,
  }),
  Schema.Struct({
    op: Schema.Literal('set_frontmatter'),
    values: Schema.optionalKey(WikiFrontmatterPatchValuesSchema),
    remove: Schema.optionalKey(RemoveFrontmatterFields),
    ...PatchBaseFields,
  }),
])

const checkFrontmatterPatch = function checkFrontmatterPatch(
  patch: typeof PatchWikiPageUnion.Type,
): string | undefined {
  if (patch.op !== 'set_frontmatter') {
    return undefined
  }
  const keys = patch.values ? Object.keys(patch.values) : []
  const remove = patch.remove ?? []
  if (Array.isArrayEmpty(keys) && Array.isReadonlyArrayEmpty(remove)) {
    return 'Provide at least one frontmatter field to set or remove'
  }
  if (remove.some((key) => keys.includes(key))) {
    return 'A frontmatter field cannot be set and removed together'
  }
  return undefined
}

export const PatchWikiPageInputSchema = PatchWikiPageUnion.check(Schema.makeFilter(checkFrontmatterPatch))

export type PatchWikiPageInput = typeof PatchWikiPageInputSchema.Type

export const PatchWikiPageMcpSchema = structInOrder([
  ['id', Schema.optionalKey(Schema.String.annotate({ description: 'Page ID' }))],
  ['slug', Schema.optionalKey(Schema.String.annotate({ description: 'Page slug (alternative to id)' }))],
  [
    'op',
    Schema.Literals([
      'append_to_section',
      'replace_section',
      'insert_after_heading',
      'append_to_page',
      'set_frontmatter',
    ]),
  ],
  [
    'heading',
    Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Target section's heading text (required for append_to_section, replace_section, insert_after_heading)",
      }),
    ),
  ],
  [
    'text',
    Schema.optionalKey(
      Schema.String.annotate({ description: 'Text to add/replace (required for every op except set_frontmatter)' }),
    ),
  ],
  [
    'values',
    Schema.optionalKey(
      WikiFrontmatterPatchValuesSchema.annotate({
        description:
          'set_frontmatter only: frontmatter keys to set (type, tags, status, ' +
          'verified_at, verified_by, owners, verify_interval, template).',
      }),
    ),
  ],
  [
    'remove',
    Schema.optionalKey(
      RemoveFrontmatterFields.annotate({
        description: 'set_frontmatter only: frontmatter keys to delete. Do not include keys also set in values.',
      }),
    ),
  ],
  [
    'baseRevision',
    PageRevisionSchema.annotate({
      description:
        'Pass {kind:"matches", revisionId} using get_wiki_page, or {kind:"no-revision"} if the page has no revision yet.',
    }),
  ],
  [
    'summary',
    Schema.optionalKey(
      RevisionSummary.annotate({
        description: 'Optional edit message/changelog note, recorded on the created revision',
      }),
    ),
  ],
])
