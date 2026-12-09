import { Effect, Predicate, Schema } from 'effect'

import * as wikiService from '#api/services/wiki.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import {
  CreatePageSchema,
  DeleteWikiPageOptionsSchema,
  PatchWikiPageMcpSchema,
  UpdatePageFields,
} from '#contracts/inputs/wiki.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { CREATE, DESTRUCTIVE, PLAIN_WRITE } from './annotations.ts'
import type { MCPTool } from './types.ts'
import { WELL_KNOWN_TYPES } from './wiki-tool-fields.ts'

const UpdateWikiPageMcpSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.String.annotate({ description: 'Page ID' })),
  slug: Schema.optionalKey(Schema.String.annotate({ description: 'Page slug (alternative to id)' })),
  title: UpdatePageFields.fields.title,
  content: UpdatePageFields.fields.content,
  parent: UpdatePageFields.fields.parent,
  newSlug: Schema.optionalKey(
    Schema.String.annotate({
      description: "Rename the page's slug; the old slug becomes a redirect so existing links keep resolving",
    }),
  ),
  baseRevision: UpdatePageFields.fields.baseRevision,
  summary: UpdatePageFields.fields.summary,
})

const DeleteWikiPageMcpSchema = Schema.Struct({
  slug: EntityIdSchema,
  ...DeleteWikiPageOptionsSchema.fields,
})

const decodeDeleteWikiPage = Schema.decodeUnknownResult(DeleteWikiPageMcpSchema)
const decodePatchWikiPageMcp = Schema.decodeUnknownResult(PatchWikiPageMcpSchema)

export const wikiEditTools: MCPTool[] = [
  {
    ...fieldsInOrder([
      ['name', 'create_wiki_page'],
      [
        'description',
        'Create a new wiki page. `content` may start with an optional YAML frontmatter block ' +
          '(`---\\ntype: runbook\\ntags: [foo]\\nstatus: draft\\n---\\n...`) — type (freeform; ' +
          `well-known values ${WELL_KNOWN_TYPES}), tags[], status (draft|current|stale|` +
          'deprecated), verified_at, verified_by, owners[], verify_interval (days), template ' +
          '(boolean) are parsed and denormalised for filtering. Invalid frontmatter (bad status/' +
          'enum, wrong type, unrecognised key) is rejected with a structured error, not ignored. ' +
          'Alternatively, pass `templateSlug` (from ' +
          "list_wiki_templates) to seed this page's content from an existing template page — " +
          'its `template: true` flag is stripped from the seeded content (the new page is not ' +
          'itself a template). `templateSlug` and `content` are mutually exclusive; a ' +
          "`templateSlug` that doesn't resolve to a page flagged template:true is rejected.",
      ],
    ]),
    inputSchema: Schema.toJsonSchemaDocument(CreatePageSchema).schema,
    ...fieldsInOrder([['annotations', CREATE]]),
    handler(input, ctx) {
      return wikiService.createWikiPage(ctx, input)
    },
  },
  {
    annotations: PLAIN_WRITE,
    description:
      'Update a wiki page by id or slug (saves a revision when content changes). Pass ' +
      '`baseRevision: {kind:"matches", revisionId}` using `get_wiki_page`, or ' +
      '`baseRevision: {kind:"no-revision"}` if it returned no revision ID. If the page ' +
      'advanced since that base, the write is rejected with a structured conflict ' +
      '(currentRevisionId + a unified diff) instead of silently overwriting. Omitting ' +
      '`baseRevision` is deprecated and keeps last-write-wins behavior. The revision pointer only ' +
      "advances on content edits, so `baseRevision` doesn't cover title/slug/parent-only " +
      'changes; those are last-write-wins against writes that finished before your call, ' +
      'but any write that lands while your call is in flight returns a 409. `content` may include a YAML ' +
      "frontmatter block (see create_wiki_page); it's re-parsed on every content edit, " +
      "replacing the page's previously-stored metadata. Omitting `content` leaves the " +
      "page's existing frontmatter metadata unchanged.",
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id, slug, newSlug, ...rest } = input
        const idOrSlug = id ?? slug
        if (!isNonEmptyText(idOrSlug)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['Either id or slug must be provided'])))
        }
        const payload = Predicate.isNotNullish(newSlug) ? { ...rest, slug: newSlug } : rest
        return yield* wikiService.updateWikiPage(ctx, idOrSlug, payload)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateWikiPageMcpSchema).schema,
    name: 'update_wiki_page',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      "Section-addressed patch operations on a wiki page's markdown, by id or slug. " +
      'Sections are addressed by exact heading text (a `#`..`######` line and everything ' +
      'up to the next heading; `#` lines inside fenced code blocks or the YAML ' +
      'frontmatter block are not headings). A heading that appears more than once on ' +
      'the page is ambiguous and rejected — patch targets must be unique. ' +
      'Ops: append_to_section (add text at the end of the ' +
      "section's body), replace_section (replace the section's body, heading kept), " +
      'insert_after_heading (insert text directly under the heading, before the ' +
      'existing body), append_to_page (append at the very end of the document, no ' +
      "heading needed), set_frontmatter (set `values` and delete the keys in `remove` in the page's YAML " +
      'frontmatter without changing the rest of the content). ' +
      '`baseRevision` is required. Use `{kind:"matches", revisionId}` from `get_wiki_page` ' +
      'or `{kind:"no-revision"}` if no revision ID was returned. Conflict ' +
      'detection is SECTION-scoped, not whole-page: two agents patching different ' +
      "sections never conflict, even if the page's revision advanced between their " +
      'reads — only the SAME section changing underneath the caller conflicts ' +
      '(append_to_page and set_frontmatter skip this check; the revision ID is only ' +
      'validated as belonging to the page). A heading miss (never existed, or ' +
      "deleted/renamed since the base revision) returns the page's current headings so " +
      'a caller can retry against reality. Creates a revision like update_wiki_page; ' +
      'ops other than set_frontmatter leave frontmatter metadata untouched beyond ' +
      'reparsing it (never stamps verified_at).',
    handler(input, ctx) {
      return Effect.gen(function* () {
        yield* decodeEffectWith(decodePatchWikiPageMcp, input)
        const { id, slug, ...rest } = input
        const idOrSlug = id ?? slug
        if (!isNonEmptyText(idOrSlug)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['Either id or slug must be provided'])))
        }
        return yield* wikiService.patchWikiPage(ctx, idOrSlug, rest)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(PatchWikiPageMcpSchema).schema,
    name: 'patch_wiki_page',
  },
  {
    annotations: DESTRUCTIVE,
    description:
      'Delete a wiki page by slug (not allowed for viewers). By default any child pages are ' +
      "promoted to the deleted page's parent; pass cascade=true to delete the whole subtree instead.",
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug, cascade } = yield* decodeEffectWith(decodeDeleteWikiPage, input)
        return yield* wikiService.deleteWikiPage(ctx, slug, { cascade })
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(DeleteWikiPageMcpSchema).schema,
    name: 'delete_wiki_page',
  },
]
