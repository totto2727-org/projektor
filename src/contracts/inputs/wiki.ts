import { Array, Effect, Predicate, Schema, SchemaTransformation } from 'effect'

import { WikiContentText, WikiTitleText } from '#contracts/free-text.ts'
import { MAX_SLUG_LENGTH, MAX_WIKI_TAG_COUNT } from '#contracts/wiki-limits.ts'

import {
  BooleanQuerySchema,
  IntQuerySchema,
  NonNegativeInt,
  PATH_SLUG_ERROR,
  PathSlugPattern,
  UuidSchema,
  fieldIssue,
  structInOrder,
} from './common.ts'
import {
  NoRevisionSchema,
  PageRevisionSchema,
  RevisionSummary,
  VerifyIntervalDays,
  WikiOwners,
  WikiStatus,
  WikiTags,
  WikiType,
  WikiVerifier,
} from './wiki-patch.ts'

export { PageRevisionSchema, PatchWikiPageInputSchema, PatchWikiPageMcpSchema } from './wiki-patch.ts'
export type { PatchWikiPageInput } from './wiki-patch.ts'

const MAX_EXPORT_PAGE_IDENTIFIER_LENGTH = 200
const MIN_PAGE_SIZE = 1
const DEFAULT_OFFSET = 0
const DEFAULT_SEARCH_PAGE_SIZE = 10
const MAX_SEARCH_PAGE_SIZE = 50
const DEFAULT_BACKFILL_PAGE_BUDGET = 200
const MAX_BACKFILL_PAGE_BUDGET = 500
const DEFAULT_MAINTENANCE_PAGE_SIZE = 50
const MAX_MAINTENANCE_PAGE_SIZE = 200
const DEFAULT_NOTIFICATIONS_PAGE_SIZE = 50
const MAX_NOTIFICATIONS_PAGE_SIZE = 200
const MAX_MARK_READ_IDS = 200
const DEFAULT_CHANGES_PAGE_SIZE = 100
const MAX_CHANGES_PAGE_SIZE = 500

/*
 * PROJ-517: no "/" — path-based wiki routing (PROJ-487) assumes single-segment
 * slugs everywhere except this schema; forbidding "/" here keeps it that way rather
 * than making every matcher (worker.ts, WikiPage.tsx, wiki-links.ts) multi-segment.
 */
export const SlugSchema = Schema.NonEmptyString.check(
  Schema.isMaxLength(MAX_SLUG_LENGTH),
  Schema.isPattern(PathSlugPattern, { message: PATH_SLUG_ERROR }),
)

const TemplateSlug = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_SLUG_LENGTH))
const NonNegativeIntQuery = IntQuerySchema.check(Schema.isGreaterThanOrEqualTo(DEFAULT_OFFSET))

const CreatePageBase = structInOrder([
  ['title', WikiTitleText],
  [
    'content',
    Schema.optionalKey(
      WikiContentText.annotate({
        description:
          'Markdown content, optionally starting with a YAML frontmatter block. Mutually exclusive with templateSlug.',
      }),
    ),
  ],
  ['parentId', Schema.optionalKey(UuidSchema.annotate({ description: 'Parent page ID for nested pages' }))],
  ['projectId', Schema.optionalKey(UuidSchema.annotate({ description: 'Project ID to scope this page to' }))],
  [
    'slug',
    Schema.optionalKey(
      SlugSchema.annotate({ description: 'URL-safe identifier; auto-generated from title if omitted' }),
    ),
  ],
  /*
   * PROJ-491 (R9): seeds this page's initial content from an existing template page
   * (services/wiki.ts#createWikiPage) — mutually exclusive with `content`.
   */
  [
    'templateSlug',
    Schema.optionalKey(
      TemplateSlug.annotate({
        description:
          "Seed this page's content from the template page at this slug/id (see list_wiki_templates). Mutually exclusive with content.",
      }),
    ),
  ],
])

export const CreatePageSchema = CreatePageBase.check(
  Schema.makeFilter((draft) =>
    Predicate.isNullish(draft.content) || Predicate.isNullish(draft.templateSlug)
      ? undefined
      : fieldIssue('templateSlug', 'content and templateSlug cannot both be provided'),
  ),
)

export const ParentMoveSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('root') }),
  Schema.Struct({ kind: Schema.Literal('page'), parentId: UuidSchema }),
])

export type ParentMove = typeof ParentMoveSchema.Type
export type PageRevision = typeof PageRevisionSchema.Type

export const wikiRevisionAt = (revisionId: string | undefined): PageRevision =>
  Predicate.isNullish(revisionId) ? { kind: 'no-revision' } : { kind: 'matches', revisionId }

export const UpdatePageFields = structInOrder([
  ['title', Schema.optionalKey(WikiTitleText)],
  [
    'content',
    Schema.optionalKey(
      WikiContentText.annotate({
        description: 'Markdown content, optionally starting with a YAML frontmatter block',
      }),
    ),
  ],
  [
    'parent',
    Schema.optionalKey(
      ParentMoveSchema.annotate({
        description: 'Use {kind:"root"} to move to the top level or {kind:"page", parentId} to move under a page.',
      }),
    ),
  ],
  ['slug', Schema.optionalKey(SlugSchema)],
  [
    'baseRevision',
    Schema.optionalKey(
      PageRevisionSchema.annotate({
        description:
          'Pass {kind:"matches", revisionId} using get_wiki_page, or {kind:"no-revision"} if the page has no revision yet.',
      }),
    ),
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

export const UpdatePageSchema = UpdatePageFields.check(
  Schema.makeFilter((draft) =>
    Predicate.isNotNullish(draft.title) ||
    Predicate.isNotNullish(draft.content) ||
    Predicate.isNotNullish(draft.parent) ||
    Predicate.isNotNullish(draft.slug)
      ? undefined
      : 'At least one of title, content, parent, or slug must be provided',
  ),
)

export const WIKI_WELL_KNOWN_TYPES = ['runbook', 'adr', 'spec', 'note'] as const

export const WikiFrontmatterSchema = structInOrder([
  ['type', Schema.optionalKey(WikiType)],
  ['tags', Schema.optionalKey(WikiTags)],
  ['status', Schema.optionalKey(WikiStatus)],
  ['verified_at', Schema.optionalKey(NonNegativeInt)],
  ['verified_by', Schema.optionalKey(WikiVerifier)],
  ['owners', Schema.optionalKey(WikiOwners)],
  ['verify_interval', Schema.optionalKey(VerifyIntervalDays)],
  ['template', Schema.optionalKey(Schema.Boolean)],
])

export type WikiFrontmatterInput = typeof WikiFrontmatterSchema.Type

const StringArray = Schema.Array(Schema.String)
type StringList = typeof StringArray.Type
const MaxTagsArray = StringArray.check(Schema.isMaxLength(MAX_WIKI_TAG_COUNT))

const TagsFilterSchema = Schema.Union([Schema.String, StringArray])
  .pipe(
    Schema.decodeTo(
      MaxTagsArray,
      SchemaTransformation.transform<StringList, string | StringList>({
        decode: (input) =>
          (Predicate.isString(input) ? input.split(',') : input).map((tag) => tag.trim()).filter(Boolean),
        encode: (tags) => tags,
      }),
    ),
  )
  .annotate({
    description: 'Filter to pages carrying at least one of these frontmatter tags (array, or a comma-separated string)',
  })

const IncludeWorkspacePagesSchema = BooleanQuerySchema.annotate({
  description:
    'When projectId is set, also include workspace-level pages (project_id IS NULL) alongside the project pages (default false)',
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false)))

const DefaultIncludeTemplates = Schema.Boolean.annotate({
  description:
    'Include template pages in the results (default false, matching search_wiki/' +
    'list_stale_pages). Use list_wiki_templates for the template-picker use case instead.',
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false)))

export const ListPagesInputSchema = structInOrder([
  ['parentId', Schema.optionalKey(Schema.String.annotate({ description: 'Filter to children of this page ID' }))],
  [
    'projectId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Filter to pages belonging to this project ID' })),
  ],
  ['tags', Schema.optionalKey(TagsFilterSchema)],
  ['type', Schema.optionalKey(WikiType)],
  [
    'status',
    Schema.optionalKey(WikiStatus.annotate({ description: 'Filter to pages whose frontmatter `status` matches' })),
  ],
  ['includeTemplates', DefaultIncludeTemplates],
  ['includeWorkspacePages', IncludeWorkspacePagesSchema],
])

export const WikiTreeInputSchema = structInOrder([
  [
    'projectId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Filter to pages belonging to this project ID' })),
  ],
  ['includeWorkspacePages', IncludeWorkspacePagesSchema],
])

const SearchWikiLimit = IntQuerySchema.check(
  Schema.isGreaterThanOrEqualTo(MIN_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_SEARCH_PAGE_SIZE),
).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_SEARCH_PAGE_SIZE)))

const DefaultOffset = NonNegativeIntQuery.pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_OFFSET)))

export const SearchWikiInputSchema = structInOrder([
  ['query', Schema.String],
  ['limit', SearchWikiLimit],
  ['offset', DefaultOffset],
  ['projectId', Schema.optionalKey(UuidSchema.annotate({ description: 'Restrict search to this project ID' }))],
  [
    'updatedSince',
    Schema.optionalKey(
      NonNegativeIntQuery.annotate({ description: 'Unix seconds — only return pages updated at or after this time' }),
    ),
  ],
  ['type', Schema.optionalKey(WikiType)],
  ['tags', Schema.optionalKey(TagsFilterSchema)],
  [
    'status',
    Schema.optionalKey(WikiStatus.annotate({ description: 'Filter to pages whose frontmatter `status` matches' })),
  ],
  ['includeWorkspacePages', IncludeWorkspacePagesSchema],
])

const DefaultAgainst = Schema.NonEmptyString.annotate({
  description: 'Another revision id, or "current" (default)',
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed('current')))

export const WikiRevisionDiffInputSchema = Schema.Struct({
  against: DefaultAgainst,
})

export const DeleteWikiPageOptionsSchema = Schema.Struct({
  cascade: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'Delete all descendant pages too, instead of promoting them' }),
  ),
})

export const ListBrokenWikiLinksInputSchema = Schema.Struct({
  projectId: Schema.optionalKey(UuidSchema.annotate({ description: 'Restrict to links from pages in this project' })),
})

export const BackfillWikiLinksCursorSchema = structInOrder([
  ['updatedAt', NonNegativeIntQuery],
  ['id', Schema.NonEmptyString],
])

const BackfillPageBudget = IntQuerySchema.check(
  Schema.isGreaterThanOrEqualTo(MIN_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_BACKFILL_PAGE_BUDGET),
)
  .annotate({ description: 'Max pages to process in this call (1-500, default 200)' })
  .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_BACKFILL_PAGE_BUDGET)))

export const BackfillWikiLinksInputSchema = Schema.Struct({
  cursor: Schema.optionalKey(
    BackfillWikiLinksCursorSchema.annotate({ description: "Resume point from a previous call's nextCursor" }),
  ),
  pageBudget: BackfillPageBudget,
  updatedSince: Schema.optionalKey(
    NonNegativeIntQuery.annotate({
      description: 'Only process pages updated at/after this unix-seconds timestamp',
    }),
  ),
})

const MaintenanceLimit = IntQuerySchema.check(
  Schema.isGreaterThanOrEqualTo(MIN_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_MAINTENANCE_PAGE_SIZE),
).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_MAINTENANCE_PAGE_SIZE)))

export const ListStaleWikiPagesInputSchema = structInOrder([
  [
    'projectId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Restrict to pages belonging to this project ID' })),
  ],
  ['limit', MaintenanceLimit],
  ['offset', DefaultOffset],
  ['includeWorkspacePages', IncludeWorkspacePagesSchema],
])

export const ListWikiTemplatesInputSchema = Schema.Struct({
  projectId: Schema.optionalKey(
    UuidSchema.annotate({ description: 'Restrict to templates belonging to this project ID' }),
  ),
})

export const WatchWikiPageInputSchema = Schema.Struct({
  subtree: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Also watch this page's current and future descendant pages" }),
  ),
})

const NotificationsLimit = IntQuerySchema.check(
  Schema.isGreaterThanOrEqualTo(MIN_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_NOTIFICATIONS_PAGE_SIZE),
).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_NOTIFICATIONS_PAGE_SIZE)))

const DefaultUnreadOnly = BooleanQuerySchema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false)))

export const ListWikiNotificationsInputSchema = structInOrder([
  ['unreadOnly', DefaultUnreadOnly],
  ['limit', NotificationsLimit],
  ['offset', DefaultOffset],
])

const MarkReadIds = StringArray.check(Schema.isMaxLength(MAX_MARK_READ_IDS)).annotate({
  description: 'Notification IDs to mark read',
})
const DefaultMarkAll = Schema.Boolean.annotate({
  description: "Mark all of the caller's notifications read",
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false)))

export const MarkWikiNotificationsReadFields = structInOrder([
  ['ids', Schema.optionalKey(MarkReadIds)],
  ['all', DefaultMarkAll],
])

const MarkReadResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('all') }),
  Schema.Struct({ kind: Schema.Literal('ids'), ids: Schema.NonEmptyArray(Schema.String) }),
])

type MarkReadFieldsType = typeof MarkWikiNotificationsReadFields.Type
type MarkReadResultType = typeof MarkReadResult.Type

const MarkWikiNotificationsReadChecked = MarkWikiNotificationsReadFields.check(
  Schema.makeFilter((input) =>
    input.all || (Predicate.isNotNullish(input.ids) && Array.isReadonlyArrayNonEmpty(input.ids))
      ? undefined
      : 'Either `all: true` or a non-empty `ids` array must be provided',
  ),
)

export const MarkWikiNotificationsReadInputSchema = MarkWikiNotificationsReadChecked.pipe(
  Schema.decodeTo(
    MarkReadResult,
    SchemaTransformation.transform<MarkReadResultType, MarkReadFieldsType>({
      decode: (input): MarkReadResultType => {
        if (input.all) {
          return { kind: 'all' }
        }
        const ids = input.ids ?? []
        const [first, ...rest] = ids
        return { kind: 'ids', ids: [first, ...rest] }
      },
      encode: (result): MarkReadFieldsType => (result.kind === 'all' ? { all: true } : { all: false, ids: result.ids }),
    }),
  ),
)

const ChangesLimit = IntQuerySchema.check(
  Schema.isGreaterThanOrEqualTo(MIN_PAGE_SIZE),
  Schema.isLessThanOrEqualTo(MAX_CHANGES_PAGE_SIZE),
).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_CHANGES_PAGE_SIZE)))

const DefaultWatchedOnly = BooleanQuerySchema.annotate({
  description: 'Restrict to pages the caller is watching (directly or via subtree)',
}).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false)))

export const ListWikiChangesInputSchema = structInOrder([
  [
    'since',
    NonNegativeIntQuery.annotate({ description: 'Unix seconds; only changes strictly after this are returned' }),
  ],
  ['limit', ChangesLimit],
  [
    'projectId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Restrict to changes on pages in this project' })),
  ],
  ['watchedOnly', DefaultWatchedOnly],
])

const ExportPageId = Schema.NonEmptyString.check(Schema.isMaxLength(MAX_EXPORT_PAGE_IDENTIFIER_LENGTH))

export const ExportWikiInputSchema = Schema.Union([
  structInOrder([
    ['scope', Schema.Literal('space')],
    ['projectId', Schema.optionalKey(UuidSchema)],
  ]),
  structInOrder([
    ['scope', Schema.Literal('subtree')],
    ['pageId', ExportPageId],
  ]),
])

const DraftHeadSchema = Schema.Union([
  NoRevisionSchema,
  Schema.Struct({ kind: Schema.Literal('matches'), revisionId: UuidSchema }),
])

export const SaveWikiDraftInputSchema = structInOrder([
  ['title', WikiTitleText],
  ['content', WikiContentText],
  [
    'baseRevisionId',
    Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "The page's latest revision ID when this draft was started. Omit if the page had no revisions yet.",
      }),
    ),
  ],
  ['draftPrecondition', Schema.optionalKey(DraftHeadSchema)],
])

export const WikiDraftRevisionInputSchema = Schema.Struct({ draftPrecondition: DraftHeadSchema })

export const VersionedWikiDraftInputSchema = structInOrder([
  ['title', WikiTitleText],
  ['content', WikiContentText],
  ['baseRevisionId', Schema.optionalKey(Schema.NonEmptyString)],
  ['draftPrecondition', DraftHeadSchema],
])

export const ListWikiTrashInputSchema = structInOrder([
  [
    'projectId',
    Schema.optionalKey(UuidSchema.annotate({ description: 'Restrict to trashed pages belonging to this project ID' })),
  ],
  ['limit', MaintenanceLimit],
  ['offset', DefaultOffset],
])
