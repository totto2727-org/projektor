import { Effect, Predicate, Schema } from 'effect'

import * as wikiService from '#api/services/wiki.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import { ListPagesInputSchema, SearchWikiInputSchema } from '#contracts/inputs/wiki.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { READ } from './annotations.ts'
import { capPage, toPage } from './serialize.ts'
import type { MCPTool } from './types.ts'
import { WIKI_DEFAULT_MAX_CHARS, WIKI_MAX_CHARS, outlineOf, sectionOf, windowText } from './windowing.ts'

const DEFAULT_WIKI_SEARCH_LIMIT = 10
const DEFAULT_WIKI_SEARCH_OFFSET = 0
const CURSOR_OFFSET_STEP = 1
const MIN_WIKI_WINDOW_CHARS = 1

const SearchWikiMcpSchema = Schema.Struct({
  ...SearchWikiInputSchema.fields,
  cursor: Schema.optionalKey(
    Schema.String.annotate({ description: "Pass the previous page's `next` unchanged (replaces offset)" }),
  ),
})

const WikiMaxChars = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(MIN_WIKI_WINDOW_CHARS),
  Schema.isLessThanOrEqualTo(WIKI_MAX_CHARS),
).annotate({ description: `Max characters of content per call (1-${WIKI_MAX_CHARS})` })

const GetWikiPageMcpSchema = Schema.Struct({
  slug: EntityIdSchema,
  maxChars: Schema.optionalKey(WikiMaxChars),
  cursor: Schema.optionalKey(Schema.String.annotate({ description: "Pass the previous window's `next` unchanged" })),
  section: Schema.optionalKey(
    Schema.String.annotate({ description: "Return only this section (a heading's text or slug, from `outline`)" }),
  ),
})

const decodeGetWikiPage = Schema.decodeUnknownResult(GetWikiPageMcpSchema)

export const wikiReadTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      'List wiki pages in the workspace, optionally filtered by parent, project, ' +
      'frontmatter type/status, or tags (any-of match)',
    handler(input, ctx) {
      return wikiService.listWikiPages(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListPagesInputSchema).schema,
    name: 'list_wiki_pages',
  },
  {
    annotations: READ,
    description:
      'Full-text search over wiki pages (FTS5, BM25-ranked, title weighted above body). ' +
      'Returns match-anchored snippets highlighted with ** markers, plus a computed ' +
      '`freshness` ({state, staleSince?}) per result when the page has a verify_interval/status ' +
      'signal; otherwise the field is omitted. type/status/tags filter on the denormalised frontmatter columns ' +
      '(R6). Results are demoted (ranked below everything else, ties broken by bm25 within ' +
      'each tier) when the page is computed-stale/unverified OR has an explicit ' +
      'status: stale|deprecated (R7). Returns `{items, next?}` — pass `next` back as `cursor`. ' +
      'See /projektor/agents/response-conventions/.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { cursor, ...rest } = input
        const cursorOffset = Predicate.isNullish(cursor) ? undefined : Number(cursor)
        if (
          Predicate.isNotNullish(cursorOffset) &&
          (!Number.isInteger(cursorOffset) || cursorOffset < DEFAULT_WIKI_SEARCH_OFFSET)
        ) {
          return yield* Effect.fail(new ValidationError(validationIssues([], { cursor: ['invalid cursor'] })))
        }
        const filters = Predicate.isNullish(cursorOffset) ? rest : { ...rest, offset: cursorOffset }
        const items = yield* wikiService.searchWiki(ctx, filters)
        // A full page means there may be more: the cursor is the next offset.
        const limit = Predicate.isNumber(filters.limit) ? filters.limit : DEFAULT_WIKI_SEARCH_LIMIT
        const offset = Predicate.isNumber(filters.offset) ? filters.offset : DEFAULT_WIKI_SEARCH_OFFSET
        const page = toPage(items, items.length >= limit ? offset + limit : undefined)
        // A cut page resumes at the first dropped result.
        return capPage(page, { cursorOf: (index) => globalThis.String(offset + index + CURSOR_OFFSET_STEP) })
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(SearchWikiMcpSchema).schema,
    name: 'search_wiki',
  },
  {
    annotations: READ,
    description:
      'Get a wiki page by slug. Long pages are windowed: `content` is at most `maxChars` ' +
      '(default 8000, max 20000) and `totalChars` is the full length; when `next` is present pass it ' +
      "back as `cursor` for the following window. `outline` lists the page's headings — pass " +
      "`section` (a heading's text or slug) to read just that section. For updates and patches, use " +
      '`baseRevision: {kind:"matches", revisionId}` with the returned ID, or ' +
      '`baseRevision: {kind:"no-revision"}` if the response omits the ID. ' +
      '`contentTruncated:true` means `content` is only part of the page: NEVER pass it back to ' +
      'update_wiki_page (that would overwrite the page with the fragment) — use patch_wiki_page. ' +
      'See /projektor/agents/response-conventions/.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { slug, cursor, section, maxChars } = yield* decodeEffectWith(decodeGetWikiPage, input)
        const max = maxChars ?? WIKI_DEFAULT_MAX_CHARS
        const page = yield* wikiService.getWikiPage(ctx, slug)
        const { content: full, ...rest } = page
        const outline = outlineOf(full)
        if (Predicate.isNotNullish(section)) {
          const body = sectionOf(full, section)
          // A miss is not an error: the outline says what sections exist.
          if (Predicate.isNullish(body)) {
            return { ...rest, outline, section, sectionFound: false }
          }
          const sectionWindow = windowText(body, { cursor, max })
          return {
            ...rest,
            ...fieldsInOrder([
              ['outline', outline],
              ['section', section],
              ['content', sectionWindow.text],
              ['totalChars', sectionWindow.totalChars],
              ['contentTruncated', true],
            ]),
            ...(isNonEmptyText(sectionWindow.next) ? { next: sectionWindow.next } : undefined),
          }
        }
        const contentWindow = windowText(full, { cursor, max })
        return {
          ...rest,
          ...fieldsInOrder([
            ['outline', outline],
            ['content', contentWindow.text],
            ['totalChars', contentWindow.totalChars],
          ]),
          ...(isNonEmptyText(contentWindow.next) || Predicate.isNotNullish(cursor)
            ? { contentTruncated: true }
            : undefined),
          ...(isNonEmptyText(contentWindow.next) ? { next: contentWindow.next } : undefined),
        }
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(GetWikiPageMcpSchema).schema,
    name: 'get_wiki_page',
  },
]
