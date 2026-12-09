import { Effect, Number, Predicate, Schema, String } from 'effect'

import * as wikiWatchersService from '#api/services/wiki-watchers.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { EMPTY_OBJECT_INPUT_SCHEMA, EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import {
  ListWikiChangesInputSchema,
  ListWikiNotificationsInputSchema,
  MarkWikiNotificationsReadFields,
  WatchWikiPageInputSchema,
} from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { PLAIN_WRITE, READ } from './annotations.ts'
import { capPage, toPage } from './serialize.ts'
import type { MCPTool } from './types.ts'

const WikiSlugInput = Schema.Struct({
  slug: EntityIdSchema.annotate({ description: 'Page ID or slug' }),
})
const WatchWikiPageMcpSchema = Schema.Struct({
  slug: EntityIdSchema.annotate({ description: 'Page ID or slug' }),
  ...WatchWikiPageInputSchema.fields,
})
const ListWikiChangesMcpSchema = Schema.Struct({
  since: Schema.optionalKey(ListWikiChangesInputSchema.fields.since),
  cursor: Schema.optionalKey(
    Schema.String.annotate({ description: "Pass the previous page's `next` unchanged (replaces `since`)" }),
  ),
  limit: ListWikiChangesInputSchema.fields.limit,
  projectId: ListWikiChangesInputSchema.fields.projectId,
  watchedOnly: ListWikiChangesInputSchema.fields.watchedOnly,
})

const decodeWikiSlug = Schema.decodeUnknownResult(WikiSlugInput)

export const wikiWatchTools: MCPTool[] = [
  {
    annotations: PLAIN_WRITE,
    description:
      'Watch a wiki page by id or slug — its changes (create is n/a here since the page ' +
      'already exists, update/patch/verify/restore/delete) will generate a per-user ' +
      'notification (list_wiki_notifications). Pass subtree=true to also watch every ' +
      'page currently OR LATER nested under this one (resolved dynamically by walking ' +
      'the page hierarchy at notify time, not a one-time snapshot). Calling this again ' +
      'for the same page updates the subtree flag rather than creating a duplicate watch. ' +
      'Template pages (frontmatter template: true) never generate notifications even if ' +
      'watched directly or via a subtree.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug } = yield* decodeEffectWith(decodeWikiSlug, input)
        const { slug: _slug, ...rest } = input
        return yield* wikiWatchersService.watchWikiPage(ctx, slug, rest)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WatchWikiPageMcpSchema).schema,
    name: 'watch_wiki_page',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Stop watching a wiki page by id or slug (a no-op if not currently watched).',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug } = yield* decodeEffectWith(decodeWikiSlug, input)
        return yield* wikiWatchersService.unwatchWikiPage(ctx, slug)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(WikiSlugInput).schema,
    name: 'unwatch_wiki_page',
  },
  {
    annotations: READ,
    description: 'List the pages the calling user is currently watching.',
    handler(_input, ctx) {
      return wikiWatchersService.listWikiWatches(ctx)
    },
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'list_wiki_watches',
  },
  {
    annotations: READ,
    description:
      "List the calling user's wiki watch notifications (newest first). Each entry " +
      'records the page (denormalised slug/title, so a notification about a page ' +
      "that's since been deleted still shows what it was about), the action " +
      "(created|updated|deleted), the actor, and whether it's been read.",
    handler(input, ctx) {
      return wikiWatchersService.listWikiNotifications(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListWikiNotificationsInputSchema).schema,
    name: 'list_wiki_notifications',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Mark wiki notifications as read, by id, or all: true for every unread one.',
    handler(input, ctx) {
      return wikiWatchersService.markWikiNotificationsRead(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(MarkWikiNotificationsReadFields).schema,
    name: 'mark_wiki_notifications_read',
  },
  {
    annotations: READ,
    description:
      'Cheap delta feed of wiki page changes since a unix-seconds timestamp — for agents ' +
      "polling 'what changed' instead of re-fetching/re-searching the whole wiki. " +
      '`since` is EXCLUSIVE; ' +
      "poll again passing the response's `next` as `cursor`, not a locally-computed timestamp, so " +
      'changes landing on the same second as the cutoff are never missed or double-' +
      'delivered. Defaults to every wiki page the caller can see (same visibility as ' +
      'list_wiki_pages/search_wiki) — pass watchedOnly=true to narrow to pages the caller ' +
      "is watching (directly or via a subtree watch). A `deleted` entry's slug/title/" +
      'projectId reflect the page as it was just before deletion (the row itself is gone).',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { cursor, ...rest } = input
        // Null / "" mean "no cursor", not "since the epoch".
        const filters =
          Predicate.isNullish(cursor) || (Predicate.isString(cursor) && String.isEmpty(cursor))
            ? rest
            : { ...rest, since: globalThis.Number(cursor) }
        if (Predicate.isNullish(filters.since) || globalThis.Number.isNaN(filters.since)) {
          return yield* Effect.fail(
            new ValidationError(
              validationIssues([], { since: ['pass since (unix seconds) or cursor from a previous `next`'] }),
            ),
          )
        }
        const result = yield* wikiWatchersService.listWikiChanges(ctx, filters)
        /*
         * `next` is present whenever the cursor moved (even if every row in the batch was filtered
         * out, so a poller keeps advancing); the feed is drained when it is absent.
         */
        const events = result.changes
        const page = toPage(events, result.nextSince > globalThis.Number(filters.since) ? result.nextSince : undefined)
        // `since` is exclusive, so a cut must not split events sharing one second.
        return capPage(
          page,
          fieldsInOrder([
            ['cursorOf', (index: number) => globalThis.String(events[index].createdAt)],
            ['canCutAt', (kept: number) => events[Number.decrement(kept)].createdAt !== events[kept]?.createdAt],
          ]),
        )
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(ListWikiChangesMcpSchema).schema,
    name: 'list_wiki_changes',
  },
]
