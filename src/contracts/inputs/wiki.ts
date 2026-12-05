import { Array, Predicate, Option } from 'effect'
import { z } from 'zod'

import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import {
  MAX_PAGE_CONTENT_LENGTH,
  MAX_PAGE_TITLE_LENGTH,
  MAX_SLUG_LENGTH,
  MAX_WIKI_TAG_COUNT,
  MAX_WIKI_TYPE_LENGTH,
} from '#contracts/wiki-limits.ts'

import { objectInOrder, BooleanQueryParam, PathSlugPattern } from './common.ts'

const MAX_REVISION_SUMMARY_LENGTH = 2000
const MAX_TAG_LENGTH = 50
const MAX_VERIFIER_LENGTH = 200
const MAX_OWNER_LENGTH = 200
const MAX_OWNER_COUNT = 50
const MAX_VERIFY_INTERVAL_DAYS = 3650
const MAX_PATCH_HEADING_LENGTH = 500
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
export const SlugSchema = z.string().nonempty().max(MAX_SLUG_LENGTH).regex(PathSlugPattern)

export const CreatePageSchema = objectInOrder([
  ['title', z.string().nonempty().max(MAX_PAGE_TITLE_LENGTH)],
  ['content', z.string().max(MAX_PAGE_CONTENT_LENGTH).optional()],
  ['parentId', z.uuid().optional()],
  ['projectId', z.uuid().optional()],
  ['slug', SlugSchema.optional()],
  /*
   * PROJ-491 (R9): seeds this page's initial content from an existing template page
   * (services/wiki.ts#createWikiPage) — must resolve to a page carrying frontmatter
   * `template: true`, or the write is rejected rather than silently falling back to
   * blank content. Mutually exclusive with `content`: which one should win is
   * ambiguous, so both together is a validation error, not a silent precedence rule.
   */
  ['templateSlug', z.string().nonempty().max(MAX_SLUG_LENGTH).optional()],
]).refine((draft) => Predicate.isNullish(draft.content) || Predicate.isNullish(draft.templateSlug), {
  message: 'content and templateSlug cannot both be provided',
  path: ['templateSlug'],
})

export const UpdatePageSchema = objectInOrder([
  ['title', z.string().nonempty().max(MAX_PAGE_TITLE_LENGTH).optional()],
  ['content', z.string().max(MAX_PAGE_CONTENT_LENGTH).optional()],
  ['parentId', z.uuid().nullable().optional()],
  /*
   * PROJ-483: renaming a page's slug leaves a wiki_redirects entry for the old
   * slug so existing links/bookmarks keep resolving (services/wiki.ts).
   */
  ['slug', SlugSchema.optional()],
  /*
   * PROJ-484: optimistic locking. Omitted → today's last-write-wins behavior
   * (deprecated, transitional). Provided → must match the page's current latest
   * revision id, or the write is rejected with a structured conflict. `null` means
   * "I read this page before it had ever been revised" (services/wiki.ts).
   */
  ['baseRevisionId', z.string().nullable().optional()],
  /*
   * PROJ-484: optional edit message/changelog note, stored on the revision
   * created for this write (only recorded when `content` changes).
   */
  ['summary', z.string().max(MAX_REVISION_SUMMARY_LENGTH).optional()],
]).refine(
  (draft) =>
    Predicate.isNotNullish(draft.title) ||
    Predicate.isNotNullish(draft.content) ||
    Option.isSome(Option.fromUndefinedOr(draft.parentId)) ||
    Predicate.isNotNullish(draft.slug),
  {
    message: 'At least one of title, content, parentId, or slug must be provided',
  },
)

/*
 * PROJ-488 (R6): the optional YAML frontmatter block parsed out of a page's `content`
 * (services/wiki-frontmatter.ts). `.strict()` — an unrecognized key (a typo like
 * `stauts:`) is a validation error rather than a silently-ignored no-op, matching the
 * ticket's "invalid frontmatter -> structured error, never silently ignored or dropped".
 * This value is real and worth keeping even as the schema grows (R7/R9 extend the key
 * set below rather than opening it up to arbitrary keys).
 *
 * PROJ-513: `type` is freeform text per the PRD ("well-known" values are suggestions,
 * not a closed set — WIKI_WELL_KNOWN_TYPES below is what the MCP tool descriptions hint
 * as options, and what the web sidebar's filter dropdown mirrors).
 * `status` stays a closed enum: the PRD gives it as an exhaustive lifecycle, not examples.
 */
export const WIKI_WELL_KNOWN_TYPES = ['runbook', 'adr', 'spec', 'note'] as const

export const WikiFrontmatterSchema = objectInOrder([
  ['type', z.string().nonempty().max(MAX_WIKI_TYPE_LENGTH).optional()],
  ['tags', z.array(z.string().nonempty().max(MAX_TAG_LENGTH)).max(MAX_WIKI_TAG_COUNT).optional()],
  ['status', z.enum(['draft', 'current', 'stale', 'deprecated']).optional()],
  /*
   * Normalized to unix seconds by services/wiki-frontmatter.ts before this schema
   * runs (YAML dates parse to JS Date instances; ISO strings are also accepted).
   */
  ['verified_at', z.number().int().nonnegative().nullable().optional()],
  ['verified_by', z.string().nonempty().max(MAX_VERIFIER_LENGTH).optional()],
  ['owners', z.array(z.string().nonempty().max(MAX_OWNER_LENGTH)).max(MAX_OWNER_COUNT).optional()],
  /*
   * Days between required re-verifications (R7/PROJ-489 consumes this; R6 only
   * stores it). Capped at 10 years to catch an obviously-wrong unit (e.g. seconds).
   */
  ['verify_interval', z.number().int().positive().max(MAX_VERIFY_INTERVAL_DAYS).optional()],
  /*
   * PROJ-491 (R9): marks this page as a reusable template, conventionally living
   * under a workspace "Templates" page. Denormalized into wiki_pages.is_template
   * (services/wiki.ts) so search/staleness queries can filter it out without
   * parsing content, and create_wiki_page's templateSlug can validate the target.
   */
  ['template', z.boolean().optional()],
]).strict()

export type WikiFrontmatterInput = z.infer<typeof WikiFrontmatterSchema>

/*
 * PROJ-488: comma-separated (`?tags=a,b`) over REST query strings, or a plain array
 * when called via MCP (JSON body) — both normalize to the same string[].
 */
const TagsFilterSchema = z.preprocess((input) => {
  if (Predicate.isString(input)) {
    return input
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean)
  }
  return input
}, z.array(z.string()).max(MAX_WIKI_TAG_COUNT).optional())

// PROJ-513: freeform, matching WikiFrontmatterSchema.type — any string filters, since
// `type` isn't a closed set.
const WikiTypeFilterSchema = z.string().nonempty().max(MAX_WIKI_TYPE_LENGTH).optional()
const WikiStatusFilterSchema = z.enum(['draft', 'current', 'stale', 'deprecated']).optional()

const IncludeWorkspacePagesSchema = BooleanQueryParam.optional().default(false)

export const ListPagesInputSchema = objectInOrder([
  ['parentId', z.string().optional()],
  ['projectId', z.uuid().optional()],
  // PROJ-488: any-of match — a page matches if it carries at least one of the given tags.
  ['tags', TagsFilterSchema],
  ['type', WikiTypeFilterSchema],
  ['status', WikiStatusFilterSchema],
  /*
   * PROJ-525: default false — templates are excluded from ordinary browsing, matching
   * search_wiki/listStaleWikiPages. The template-picker's own use case (listWikiTemplates)
   * is a separate function, unaffected by this flag; this is for a caller of
   * listWikiPages itself that specifically wants templates included.
   */
  ['includeTemplates', z.boolean().optional().default(false)],
  ['includeWorkspacePages', IncludeWorkspacePagesSchema],
])

export const WikiTreeInputSchema = objectInOrder([
  ['projectId', z.uuid().optional()],
  ['includeWorkspacePages', IncludeWorkspacePagesSchema],
])

export const SearchWikiInputSchema = objectInOrder([
  ['query', z.string()],
  [
    'limit',
    z.coerce.number().int().min(MIN_PAGE_SIZE).max(MAX_SEARCH_PAGE_SIZE).optional().default(DEFAULT_SEARCH_PAGE_SIZE),
  ],
  ['offset', z.coerce.number().int().nonnegative().optional().default(DEFAULT_OFFSET)],
  ['projectId', z.uuid().optional()],
  // Unix seconds — only pages updated at/after this time are returned.
  ['updatedSince', z.coerce.number().int().nonnegative().optional()],
  /*
   * PROJ-488: type/tags/status are now implemented filters (denormalized wiki_pages
   * columns, joined against the FTS match) — see services/wiki.ts#searchWiki.
   */
  ['type', WikiTypeFilterSchema],
  ['tags', TagsFilterSchema],
  ['status', WikiStatusFilterSchema],
  ['includeWorkspacePages', IncludeWorkspacePagesSchema],
])

// PROJ-492 (R10): `against` is either another revision id or the literal string
// "current" (default) meaning the page's live content.
export const WikiRevisionDiffInputSchema = z.object({
  against: z.string().nonempty().optional().default('current'),
})

export const DeleteWikiPageOptionsSchema = z.object({
  /*
   * Default (false): children are promoted to the deleted page's parent. true: the
   * deleted page's entire subtree is removed too.
   */
  cascade: z.boolean().optional().default(false),
})

// PROJ-485: broken-link reporting, optionally scoped to a project.
export const ListBrokenWikiLinksInputSchema = z.object({
  projectId: z.uuid().optional(),
})

/*
 * PROJ-815: a page-id/updated_at cursor — pages are walked in (updatedAt, id) order, so
 * resuming means "everything strictly after this pair". Both fields must travel together
 * (updatedAt alone is ambiguous when several pages share a second).
 */
export const BackfillWikiLinksCursorSchema = objectInOrder([
  ['updatedAt', z.coerce.number().int().nonnegative()],
  ['id', z.string().nonempty()],
])

/*
 * PROJ-815: incremental/resumable backfill. `pageBudget` bounds how many pages one call
 * processes (and therefore its D1 call count — see backfillWikiLinks); `cursor` resumes a
 * previous call; `updatedSince` limits the scope to pages touched at/after that time
 * (e.g. "just what changed since the last run").
 */
export const BackfillWikiLinksInputSchema = z.object({
  cursor: BackfillWikiLinksCursorSchema.nullish(),
  pageBudget: z.coerce
    .number()
    .int()
    .min(MIN_PAGE_SIZE)
    .max(MAX_BACKFILL_PAGE_BUDGET)
    .optional()
    .default(DEFAULT_BACKFILL_PAGE_BUDGET),
  updatedSince: z.coerce.number().int().nonnegative().optional(),
})

/*
 * PROJ-489 (R7): the maintenance queue of computed-stale/unverified/explicitly stale-or-
 * deprecated pages (services/wiki.ts#listStaleWikiPages).
 */
export const ListStaleWikiPagesInputSchema = objectInOrder([
  ['projectId', z.uuid().optional()],
  [
    'limit',
    z.coerce
      .number()
      .int()
      .min(MIN_PAGE_SIZE)
      .max(MAX_MAINTENANCE_PAGE_SIZE)
      .optional()
      .default(DEFAULT_MAINTENANCE_PAGE_SIZE),
  ],
  ['offset', z.coerce.number().int().nonnegative().optional().default(DEFAULT_OFFSET)],
  ['includeWorkspacePages', IncludeWorkspacePagesSchema],
])

/*
 * PROJ-490 (R8): section-addressed patch operations. `baseRevisionId` is required
 * (not optional, unlike UpdatePageSchema) — patch_wiki_page is a new tool with no
 * last-write-wins transition period to preserve; every patch declares what it read.
 * `null` means "the page has never been revised" (same convention as UpdatePageSchema).
 */
const PatchBaseFields = {
  baseRevisionId: z.string().nullable(),
  summary: z.string().max(MAX_REVISION_SUMMARY_LENGTH).optional(),
}

export const WikiFrontmatterPatchValuesSchema = objectInOrder([
  ['type', z.string().nonempty().max(MAX_WIKI_TYPE_LENGTH).nullable().optional()],
  ['tags', z.array(z.string().nonempty().max(MAX_TAG_LENGTH)).max(MAX_WIKI_TAG_COUNT).nullable().optional()],
  ['status', z.enum(['draft', 'current', 'stale', 'deprecated']).nullable().optional()],
  ['verified_at', z.union([z.number(), z.string()]).nullable().optional()],
  ['verified_by', z.string().nonempty().max(MAX_VERIFIER_LENGTH).nullable().optional()],
  ['owners', z.array(z.string().nonempty().max(MAX_OWNER_LENGTH)).max(MAX_OWNER_COUNT).nullable().optional()],
  ['verify_interval', z.number().int().positive().max(MAX_VERIFY_INTERVAL_DAYS).nullable().optional()],
  ['template', z.boolean().nullable().optional()],
])
  .strict()
  .refine((patch) => Array.isArrayNonEmpty(Object.keys(patch)), {
    message: 'values must include at least one frontmatter key',
  })

export type WikiFrontmatterPatchValues = z.infer<typeof WikiFrontmatterPatchValuesSchema>

const AppendSectionFields = fieldsInOrder([
  ['op', z.literal('append_to_section')],
  ['heading', z.string().nonempty().max(MAX_PATCH_HEADING_LENGTH)],
  ['text', z.string().nonempty().max(MAX_PAGE_CONTENT_LENGTH)],
])

const ReplaceSectionFields = fieldsInOrder([
  ['op', z.literal('replace_section')],
  ['heading', z.string().nonempty().max(MAX_PATCH_HEADING_LENGTH)],
  ['text', z.string().max(MAX_PAGE_CONTENT_LENGTH)],
])

const InsertAfterHeadingFields = fieldsInOrder([
  ['op', z.literal('insert_after_heading')],
  ['heading', z.string().nonempty().max(MAX_PATCH_HEADING_LENGTH)],
  ['text', z.string().nonempty().max(MAX_PAGE_CONTENT_LENGTH)],
])

export const PatchWikiPageInputSchema = z.discriminatedUnion('op', [
  z.object({
    ...AppendSectionFields,
    ...PatchBaseFields,
  }),
  z.object({
    ...ReplaceSectionFields,
    ...PatchBaseFields,
  }),
  z.object({
    ...InsertAfterHeadingFields,
    ...PatchBaseFields,
  }),
  z.object({
    op: z.literal('append_to_page'),
    text: z.string().nonempty().max(MAX_PAGE_CONTENT_LENGTH),
    ...PatchBaseFields,
  }),
  z.object({
    op: z.literal('set_frontmatter'),
    values: WikiFrontmatterPatchValuesSchema,
    ...PatchBaseFields,
  }),
])

export type PatchWikiPageInput = z.infer<typeof PatchWikiPageInputSchema>

/*
 * PROJ-491 (R9): the template picker (services/wiki.ts#listWikiTemplates). Templates are
 * primarily workspace-global by convention, but a project-scoped template is allowed
 * (same project-visibility rule as any other project-scoped page) — projectId narrows to
 * one project's templates rather than restricting the picker to workspace-only pages.
 */
export const ListWikiTemplatesInputSchema = z.object({
  projectId: z.uuid().optional(),
})

// PROJ-493 (R11): watch a page, or its whole current+future subtree.
export const WatchWikiPageInputSchema = z.object({
  subtree: z.boolean().optional().default(false),
})

export const ListWikiNotificationsInputSchema = objectInOrder([
  ['unreadOnly', BooleanQueryParam.optional().default(false)],
  [
    'limit',
    z.coerce
      .number()
      .int()
      .min(MIN_PAGE_SIZE)
      .max(MAX_NOTIFICATIONS_PAGE_SIZE)
      .optional()
      .default(DEFAULT_NOTIFICATIONS_PAGE_SIZE),
  ],
  ['offset', z.coerce.number().int().nonnegative().optional().default(DEFAULT_OFFSET)],
])

export const MarkWikiNotificationsReadInputSchema = objectInOrder([
  ['ids', z.array(z.string()).max(MAX_MARK_READ_IDS).optional()],
  ['all', z.boolean().optional().default(false)],
]).refine((input) => input.all || (Predicate.isNotNullish(input.ids) && Array.isArrayNonEmpty(input.ids)), {
  message: 'Either `all: true` or a non-empty `ids` array must be provided',
})

/*
 * PROJ-493 (R11): list_wiki_changes — cheap delta polling for agents. `since` is
 * EXCLUSIVE (changes strictly after that unix-second timestamp); poll again with the
 * response's own `nextSince` value, not a locally-computed timestamp, to avoid missing
 * or double-delivering changes that land on the same second as the cutoff. Defaults to
 * every wiki page the caller can currently see (matching list_wiki_pages/search_wiki
 * visibility) rather than only watched pages — see services/wiki-watchers.ts for why.
 * Pass watchedOnly=true to narrow to pages the caller is (directly or via subtree)
 * watching.
 */
export const ListWikiChangesInputSchema = objectInOrder([
  ['since', z.coerce.number().int().nonnegative()],
  [
    'limit',
    z.coerce.number().int().min(MIN_PAGE_SIZE).max(MAX_CHANGES_PAGE_SIZE).optional().default(DEFAULT_CHANGES_PAGE_SIZE),
  ],
  ['projectId', z.uuid().optional()],
  ['watchedOnly', BooleanQueryParam.optional().default(false)],
])

/*
 * PROJ-497 (R15): per-space or per-subtree markdown export. `scope: "space"` exports
 * every page in the given project (or, when `projectId` is omitted, every workspace-
 * level page); `scope: "subtree"` exports the given page plus its full descendant
 * chain. `pageId` accepts a slug or id, matching every other single-page endpoint.
 */
export const ExportWikiInputSchema = z.discriminatedUnion('scope', [
  objectInOrder([
    ['scope', z.literal('space')],
    ['projectId', z.uuid().optional()],
  ]),
  objectInOrder([
    ['scope', z.literal('subtree')],
    ['pageId', z.string().nonempty().max(MAX_EXPORT_PAGE_IDENTIFIER_LENGTH)],
  ]),
])

/*
 * PROJ-495 (R13): server-side per-user draft, replacing the PROJ-227 localStorage
 * autosave. title/content are both required (a draft is always a full snapshot of the
 * editor state, not a partial patch). baseRevisionId is optional/nullable, but unlike
 * UpdatePageSchema's "omitted preserves last-write-wins" convention, a draft's
 * baseRevisionId column has no tri-state to preserve — saveWikiDraft (services/
 * wiki-drafts.ts) coerces an omitted value to `null` on every save (insert or upsert),
 * same as an explicit `null`, meaning "the page had no revisions yet when the draft was
 * started". Callers that want to keep the draft's existing baseRevisionId must resend it
 * explicitly (the WikiPage.tsx client always does).
 */
export const SaveWikiDraftInputSchema = objectInOrder([
  ['title', z.string().nonempty().max(MAX_PAGE_TITLE_LENGTH)],
  ['content', z.string().max(MAX_PAGE_CONTENT_LENGTH)],
  ['baseRevisionId', z.string().nullable().optional()],
  ['expectedDraftRevision', z.uuid().nullable().optional()],
])

export const WikiDraftRevisionInputSchema = z.object({ expectedDraftRevision: z.uuid().nullable() })
export const VersionedWikiDraftInputSchema = SaveWikiDraftInputSchema.required({ expectedDraftRevision: true })

// PROJ-496 (R14): trash listing (services/wiki.ts#listWikiTrash) — same shape/limits as
// ListStaleWikiPagesInputSchema.
export const ListWikiTrashInputSchema = objectInOrder([
  ['projectId', z.uuid().optional()],
  [
    'limit',
    z.coerce
      .number()
      .int()
      .min(MIN_PAGE_SIZE)
      .max(MAX_MAINTENANCE_PAGE_SIZE)
      .optional()
      .default(DEFAULT_MAINTENANCE_PAGE_SIZE),
  ],
  ['offset', z.coerce.number().int().nonnegative().optional().default(DEFAULT_OFFSET)],
])
