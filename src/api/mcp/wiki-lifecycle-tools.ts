import { Effect, Schema } from 'effect'

import * as wikiDraftsService from '#api/services/wiki-drafts.ts'
import * as wikiService from '#api/services/wiki.ts'
import { EMPTY_OBJECT_INPUT_SCHEMA, EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import { ListWikiTrashInputSchema, SaveWikiDraftInputSchema } from '#contracts/inputs/wiki.ts'

import { DESTRUCTIVE, PLAIN_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const WikiSlugInput = Schema.Struct({
  slug: EntityIdSchema.annotate({ description: 'Page ID or slug' }),
})
const SaveWikiDraftMcpSchema = Schema.Struct({
  slug: EntityIdSchema.annotate({ description: 'Page ID or slug' }),
  title: SaveWikiDraftInputSchema.fields.title,
  content: SaveWikiDraftInputSchema.fields.content,
  baseRevisionId: SaveWikiDraftInputSchema.fields.baseRevisionId,
})
const TrashedPageIdInput = Schema.Struct({
  id: EntityIdSchema.annotate({ description: 'Trashed page ID' }),
})

const decodeWikiSlug = Schema.decodeUnknownResult(WikiSlugInput)
const decodeTrashedPageId = Schema.decodeUnknownResult(TrashedPageIdInput)

export const wikiLifecycleTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      "Get the calling user's saved server-side draft for a wiki page by id or slug " +
      'Returns `{kind:"found", draft}` or `{kind:"missing"}`. The draft records the ' +
      "page's revision ID when the draft was started. When publishing, pass the draft's " +
      '`baseRevisionId` to update_wiki_page or patch_wiki_page as `baseRevision: {kind:"matches", revisionId}`. ' +
      'If the draft omits `baseRevisionId`, pass `baseRevision: {kind:"no-revision"}`. ' +
      'Updates reject a stale base. Section patches check only the target section for conflicts.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug } = yield* decodeEffectWith(decodeWikiSlug, input)
        return yield* wikiDraftsService.getWikiDraft(ctx, slug)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WikiSlugInput).schema,
    name: 'get_wiki_draft',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      "Save (upsert) the calling user's draft for a wiki page by id or slug. One draft " +
      'per (page, user) — calling this again overwrites the previous draft rather than ' +
      'creating a new one. Not a revision and not visible to other users. Callers should ' +
      'debounce their own call frequency (e.g. ~1s after the last edit) — this tool does ' +
      'no server-side throttling.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug } = yield* decodeEffectWith(decodeWikiSlug, input)
        const { slug: _slug, ...rest } = input
        return yield* wikiDraftsService.saveWikiDraft(ctx, slug, rest)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(SaveWikiDraftMcpSchema).schema,
    name: 'save_wiki_draft',
  },
  {
    annotations: DESTRUCTIVE,
    description:
      "Delete the calling user's draft for a wiki page by id or slug (a no-op if there " +
      'is none). Call this after a successful publish, or whenever the user explicitly ' +
      'discards unsaved changes.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug } = yield* decodeEffectWith(decodeWikiSlug, input)
        return yield* wikiDraftsService.discardWikiDraft(ctx, slug)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WikiSlugInput).schema,
    name: 'discard_wiki_draft',
  },
  {
    annotations: READ,
    description:
      'List trashed (soft-deleted) wiki pages in the workspace, optionally scoped to a ' +
      'project. Same visibility rule as list_wiki_pages — a project-scoped trashed page ' +
      'only appears for callers who could see that project. Each result includes ' +
      '`purgeAfter` (unix seconds) — the page is permanently removed by purge_wiki_trash ' +
      'once that time passes (30 days after deletion).',
    handler(input, ctx) {
      return wikiService.listWikiTrash(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListWikiTrashInputSchema).schema,
    name: 'list_wiki_trash',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      'Restore a trashed wiki page by ID (not slug — trashed pages can share a ' +
      'now-recycled slug; use list_wiki_trash to find the ID). Requires the same ' +
      'permission as delete_wiki_page. ' +
      'If this page was cascade-trashed together with descendants, the whole subtree is ' +
      "restored as one batch — the response's restoredCount reports how many pages came " +
      "back. Rejected with a structured conflict (no partial restore) if the ID's own " +
      "slug OR any descendant's slug has since been taken by another live page — the " +
      'conflict names the colliding slug; rename that page first, then retry. The ' +
      "restored page's parent may itself still be trashed; if so the page appears as a " +
      'root until the parent is also restored.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeTrashedPageId, input)
        return yield* wikiService.undeleteWikiPage(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(TrashedPageIdInput).schema,
    name: 'undelete_wiki_page',
  },
  {
    annotations: DESTRUCTIVE,
    description:
      "Permanently remove every wiki page in the workspace that's been trashed for at " +
      'least 30 days — deletes R2 attachment objects, wiki_revisions/wiki_links/' +
      'wiki_watchers/wiki_drafts/wiki_redirects rows, and the page row itself, re-parenting ' +
      'any live child left pointing at a purged page. Irreversible. Owner/admin only. Also ' +
      'runs automatically once daily via a Workers Cron Trigger — call this manually only ' +
      'to force an off-cycle purge.',
    handler(_input, ctx) {
      return wikiService.purgeExpiredWikiPages(ctx)
    },
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'purge_wiki_trash',
  },
]
