import { Effect, Predicate } from 'effect'

import * as wikiService from '#api/services/wiki.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { READ } from './annotations.ts'
import {
  fieldsInOrder,
  objectInputSchema,
  requiredObjectInputSchema,
  describedInputProperty,
  requireStringArgument,
  optionalStringArgument,
} from './input-schema.ts'
import { capPage, toPage } from './serialize.ts'
import type { MCPTool } from './types.ts'
import { TYPE_FILTER_DESCRIPTION, INCLUDE_WORKSPACE_PAGES_PROPERTY } from './wiki-tool-fields.ts'
import { outlineOf, sectionOf, WIKI_DEFAULT_MAX_CHARS, WIKI_MAX_CHARS, windowText } from './windowing.ts'

const DEFAULT_WIKI_SEARCH_LIMIT = 10
const DEFAULT_WIKI_SEARCH_OFFSET = 0
const CURSOR_OFFSET_STEP = 1
const MIN_WIKI_WINDOW_CHARS = 1

export const wikiReadTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      'List wiki pages in the workspace, optionally filtered by parent, project, ' +
      'frontmatter type/status, or tags (any-of match)',
    handler(input, ctx) {
      return wikiService.listWikiPages(ctx, input)
    },
    inputSchema: objectInputSchema({
      parentId: describedInputProperty('string', 'Filter to children of this page ID'),
      projectId: describedInputProperty('string', 'Filter to pages belonging to this project ID'),
      type: describedInputProperty('string', TYPE_FILTER_DESCRIPTION),
      status: {
        type: 'string',
        enum: ['draft', 'current', 'stale', 'deprecated'],
        description: 'Filter to pages whose frontmatter `status` matches',
      },
      tags: {
        type: ['array', 'string'],
        items: { type: 'string' },
        description:
          'Filter to pages carrying at least one of these frontmatter tags (array, or a comma-separated string)',
      },
      includeTemplates: {
        type: 'boolean',
        default: false,
        description:
          'Include template pages in the results (default false, matching search_wiki/' +
          'list_stale_pages). Use list_wiki_templates for the template-picker use case instead.',
      },
      includeWorkspacePages: INCLUDE_WORKSPACE_PAGES_PROPERTY,
    }),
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
    inputSchema: requiredObjectInputSchema(['query'], {
      query: { type: 'string' },
      limit: { type: 'number', default: DEFAULT_WIKI_SEARCH_LIMIT },
      offset: { type: 'number', default: DEFAULT_WIKI_SEARCH_OFFSET },
      cursor: describedInputProperty('string', "Pass the previous page's `next` unchanged (replaces offset)"),
      projectId: describedInputProperty('string', 'Restrict search to this project ID'),
      updatedSince: describedInputProperty('number', 'Unix seconds — only return pages updated at or after this time'),
      type: describedInputProperty('string', TYPE_FILTER_DESCRIPTION),
      tags: {
        type: ['array', 'string'],
        items: { type: 'string' },
        description:
          'Filter to pages carrying at least one of these frontmatter tags (array, or a comma-separated string)',
      },
      status: {
        type: 'string',
        enum: ['draft', 'current', 'stale', 'deprecated'],
        description: 'Filter to pages whose frontmatter `status` matches',
      },
      includeWorkspacePages: INCLUDE_WORKSPACE_PAGES_PROPERTY,
    }),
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
        const slug = requireStringArgument(input.slug, 'slug')
        const cursor = optionalStringArgument(input.cursor, 'cursor')
        const section = optionalStringArgument(input.section, 'section')
        const max = input.maxChars ?? WIKI_DEFAULT_MAX_CHARS
        if (!Predicate.isNumber(max) || !Number.isInteger(max) || max < MIN_WIKI_WINDOW_CHARS || max > WIKI_MAX_CHARS) {
          return yield* Effect.fail(
            new ValidationError(
              validationIssues([], {
                maxChars: [`must be an integer from ${MIN_WIKI_WINDOW_CHARS} to ${WIKI_MAX_CHARS}`],
              }),
            ),
          )
        }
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
    inputSchema: requiredObjectInputSchema(['slug'], {
      slug: { type: 'string' },
      maxChars: {
        type: 'number',
        default: WIKI_DEFAULT_MAX_CHARS,
        description: `Max characters of content per call (1-${WIKI_MAX_CHARS})`,
      },
      cursor: describedInputProperty('string', "Pass the previous window's `next` unchanged"),
      section: describedInputProperty('string', "Return only this section (a heading's text or slug, from `outline`)"),
    }),
    name: 'get_wiki_page',
  },
]
