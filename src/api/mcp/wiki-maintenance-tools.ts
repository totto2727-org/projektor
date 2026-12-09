import { Effect, Schema } from 'effect'

import * as wikiService from '#api/services/wiki.ts'
import { EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import {
  BackfillWikiLinksInputSchema,
  ListBrokenWikiLinksInputSchema,
  ListStaleWikiPagesInputSchema,
  ListWikiTemplatesInputSchema,
  WikiRevisionDiffInputSchema,
  WikiTreeInputSchema,
} from '#contracts/inputs/wiki.ts'

import { PLAIN_WRITE, READ } from './annotations.ts'
import { toPage } from './serialize.ts'
import type { MCPTool } from './types.ts'

const BacklinksSlugInput = Schema.Struct({
  slug: EntityIdSchema.annotate({ description: 'Page ID or slug to find backlinks for' }),
})
const WikiSlugInput = Schema.Struct({
  slug: EntityIdSchema.annotate({ description: 'Page ID or slug' }),
})
const WikiRevisionInput = Schema.Struct({
  slug: EntityIdSchema,
  revisionId: EntityIdSchema,
})
const WikiRevisionDiffMcpInput = Schema.Struct({
  slug: EntityIdSchema,
  revisionId: EntityIdSchema,
  against: WikiRevisionDiffInputSchema.fields.against,
})

const decodeWikiSlug = Schema.decodeUnknownResult(WikiSlugInput)
const decodeWikiRevision = Schema.decodeUnknownResult(WikiRevisionInput)

export const wikiMaintenanceTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      'Get the wiki page hierarchy as a nested tree, optionally filtered by project. Returns ' +
      '`{items}` — the root nodes (see /projektor/agents/response-conventions/).',
    handler(input, ctx) {
      return Effect.gen(function* () {
        return toPage(yield* wikiService.getWikiTree(ctx, input))
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WikiTreeInputSchema).schema,
    name: 'wiki_tree',
  },
  {
    annotations: READ,
    description:
      'List pages that link to the given page via a resolved [[wikilink]] or same-workspace ' +
      'URL (id-backed, so renames never break a backlink). Each result includes a snippet of ' +
      "the citing text when it can still be located in the source page's current content.",
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug } = yield* decodeEffectWith(decodeWikiSlug, input)
        return yield* wikiService.getWikiBacklinks(ctx, slug)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(BacklinksSlugInput).schema,
    name: 'get_backlinks',
  },
  {
    annotations: READ,
    description:
      'List unresolved wiki links in the workspace — [[Target]]/URL links whose target ' +
      "title or slug didn't match any page at write time. Useful as a maintenance queue. " +
      'A broken link auto-resolves when a page matching its title/slug is created, ' +
      'renamed to match it, or restored from the trash (PROJ-814); backfill_wiki_links ' +
      '(or re-saving the linking page) also still re-resolves it.',
    handler(input, ctx) {
      return wikiService.listBrokenWikiLinks(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListBrokenWikiLinksInputSchema).schema,
    name: 'list_broken_wiki_links',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      'Idempotent, safe-to-re-run recompute of the wiki_links graph for pages in the ' +
      'workspace, one page-budget-sized chunk per call (default 200, max 500) so it can run ' +
      'incrementally and resume after a timeout. Skips trashed pages. Pass back `nextCursor` ' +
      'as `cursor` to continue; call repeatedly until `nextCursor` is absent. `updatedSince` ' +
      '(unix seconds) limits the scope to pages touched at/after that time. Owner/admin only.',
    handler(input, ctx) {
      return wikiService.backfillWikiLinks(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(BackfillWikiLinksInputSchema).schema,
    name: 'backfill_wiki_links',
  },
  {
    annotations: READ,
    description: 'List revision history for a wiki page',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug } = yield* decodeEffectWith(decodeWikiSlug, input)
        return yield* wikiService.listWikiRevisions(ctx, slug)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WikiSlugInput).schema,
    name: 'list_wiki_revisions',
  },
  {
    annotations: READ,
    description: 'Get the content of a specific wiki revision by its ID',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug, revisionId } = yield* decodeEffectWith(decodeWikiRevision, input)
        return yield* wikiService.getWikiRevision(ctx, slug, revisionId)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WikiRevisionInput).schema,
    name: 'get_wiki_revision',
  },
  {
    annotations: READ,
    description:
      'Server-side unified diff between one revision (revisionId) and either another ' +
      "revision or the page's current content. `against` is a revision id or the literal " +
      'string "current" (default when omitted). Same unified diff format as ' +
      "update_wiki_page/patch_wiki_page's conflict responses (--- base / +++ current, " +
      '@@ hunk headers).',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug, revisionId } = yield* decodeEffectWith(decodeWikiRevision, input)
        return yield* wikiService.getWikiRevisionDiff(ctx, slug, revisionId, { against: input.against })
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WikiRevisionDiffMcpInput).schema,
    name: 'get_wiki_revision_diff',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      'Stamp a wiki page as freshly verified — sets its frontmatter verified_at to now and ' +
      "verified_by to the CALLING user's email (never caller-supplied). Rewrites the page's " +
      'frontmatter block (creating one if it had none) and records a revision, same as any ' +
      'other content edit — including its conflict check, so a concurrent edit racing the ' +
      'stamp is rejected rather than reverted. Not allowed for viewers.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug } = yield* decodeEffectWith(decodeWikiSlug, input)
        return yield* wikiService.verifyWikiPage(ctx, slug)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WikiSlugInput).schema,
    name: 'verify_wiki_page',
  },
  {
    annotations: READ,
    description:
      'Maintenance queue of wiki pages that need re-verification: computed-stale ' +
      '(verify_interval elapsed since verified_at), unverified (verify_interval declared but ' +
      'never verified), or explicitly status: stale|deprecated. Same rule search_wiki uses to ' +
      'demote results (R7).',
    handler(input, ctx) {
      return wikiService.listStaleWikiPages(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListStaleWikiPagesInputSchema).schema,
    name: 'list_stale_pages',
  },
  {
    annotations: READ,
    description:
      'List pages flagged as templates (frontmatter `template: true`) — the picker ' +
      "create_wiki_page's `templateSlug` draws from. Templates are conventionally " +
      "workspace-global (living under a workspace 'Templates' page) but a project-scoped " +
      'template is allowed and follows the same project-visibility rule as any other ' +
      'project-scoped page.',
    handler(input, ctx) {
      return wikiService.listWikiTemplates(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListWikiTemplatesInputSchema).schema,
    name: 'list_wiki_templates',
  },
]
