import { Effect, Predicate } from 'effect'
import { z } from 'zod'

import * as wikiService from '#api/services/wiki.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { UpdatePageSchema } from '#contracts/inputs/wiki.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { CREATE, DESTRUCTIVE, PLAIN_WRITE } from './annotations.ts'
import {
  objectInputSchema,
  requiredObjectInputSchema,
  describedInputProperty,
  requireStringArgument,
} from './input-schema.ts'
import type { MCPTool } from './types.ts'
import { WELL_KNOWN_TYPES } from './wiki-tool-fields.ts'

const { $schema: _revisionDialect, ...revisionInput } = z.toJSONSchema(UpdatePageSchema.shape.baseRevision.unwrap(), {
  io: 'input',
})
const { $schema: _parentDialect, ...parentInput } = z.toJSONSchema(UpdatePageSchema.shape.parent.unwrap(), {
  io: 'input',
})

const baseRevisionProperty = {
  ...revisionInput,
  type: 'object',
  description:
    'Pass {kind:"matches", revisionId} using get_wiki_page, or {kind:"no-revision"} if the page has no revision yet.',
}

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
    inputSchema: requiredObjectInputSchema(['title'], {
      title: { type: 'string' },
      slug: describedInputProperty('string', 'URL-safe identifier; auto-generated from title if omitted'),
      content: describedInputProperty(
        'string',
        'Markdown content, optionally starting with a YAML frontmatter block. ' +
          'Mutually exclusive with templateSlug.',
      ),
      templateSlug: describedInputProperty(
        'string',
        "Seed this page's content from the template page at this slug/id (see " +
          'list_wiki_templates). Mutually exclusive with content.',
      ),
      parentId: describedInputProperty('string', 'Parent page ID for nested pages'),
      projectId: describedInputProperty('string', 'Project ID to scope this page to'),
    }),
    ...fieldsInOrder([['annotations', CREATE]]),
    handler(input, ctx) {
      return Effect.gen(function* () {
        const result = yield* wikiService.createWikiPage(ctx, input)
        return result
      })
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
        const result = yield* wikiService.updateWikiPage(ctx, idOrSlug, payload)
        return result
      })
    },
    inputSchema: objectInputSchema({
      id: describedInputProperty('string', 'Page ID'),
      slug: describedInputProperty('string', 'Page slug (alternative to id)'),
      title: { type: 'string' },
      content: describedInputProperty('string', 'Markdown content, optionally starting with a YAML frontmatter block'),
      parent: {
        ...parentInput,
        type: 'object',
        description: 'Use {kind:"root"} to move to the top level or {kind:"page", parentId} to move under a page.',
      },
      newSlug: describedInputProperty(
        'string',
        "Rename the page's slug; the old slug becomes a redirect so existing links keep resolving",
      ),
      baseRevision: baseRevisionProperty,
      summary: describedInputProperty(
        'string',
        'Optional edit message/changelog note, recorded on the created revision',
      ),
    }),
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
        const { id, slug, ...rest } = input
        const idOrSlug = id ?? slug
        if (!isNonEmptyText(idOrSlug)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['Either id or slug must be provided'])))
        }
        const result = yield* wikiService.patchWikiPage(ctx, idOrSlug, rest)
        return result
      })
    },
    inputSchema: requiredObjectInputSchema(['op', 'baseRevision'], {
      id: describedInputProperty('string', 'Page ID'),
      slug: describedInputProperty('string', 'Page slug (alternative to id)'),
      op: {
        type: 'string',
        enum: ['append_to_section', 'replace_section', 'insert_after_heading', 'append_to_page', 'set_frontmatter'],
      },
      heading: describedInputProperty(
        'string',
        "Target section's heading text (required for append_to_section, replace_section, insert_after_heading)",
      ),
      text: describedInputProperty('string', 'Text to add/replace (required for every op except set_frontmatter)'),
      values: describedInputProperty(
        'object',
        'set_frontmatter only: frontmatter keys to set (type, tags, status, ' +
          'verified_at, verified_by, owners, verify_interval, template).',
      ),
      remove: {
        type: 'array',
        items: { type: 'string' },
        description: 'set_frontmatter only: frontmatter keys to delete. Do not include keys also set in values.',
      },
      baseRevision: baseRevisionProperty,
      summary: describedInputProperty(
        'string',
        'Optional edit message/changelog note, recorded on the created revision',
      ),
    }),
    name: 'patch_wiki_page',
  },
  {
    annotations: DESTRUCTIVE,
    description:
      'Delete a wiki page by slug (not allowed for viewers). By default any child pages are ' +
      "promoted to the deleted page's parent; pass cascade=true to delete the whole subtree instead.",
    handler(input, ctx) {
      const { slug, cascade } = input
      return wikiService.deleteWikiPage(ctx, requireStringArgument(slug, 'slug'), { cascade })
    },
    inputSchema: requiredObjectInputSchema(['slug'], {
      slug: { type: 'string' },
      cascade: {
        type: 'boolean',
        default: false,
        description: 'Delete all descendant pages too, instead of promoting them',
      },
    }),
    name: 'delete_wiki_page',
  },
]
