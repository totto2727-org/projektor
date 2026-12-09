import {
  Array,
  Iterable,
  Number,
  Option,
  Predicate,
  Result,
  Schema,
  SchemaTransformation,
  String,
  Struct,
} from 'effect'

import { ValidationError } from '#contracts/errors.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { FieldEntries } from '#contracts/ordered-fields.ts'

/*
 * PROJ-891 (builds on PROJ-931): MCP-only response shaping. Applied in the MCP layer, not
 * the service. This is presentation for the token-metered MCP surface.
 */

/** Every tool description that shapes results says this, so a caller sees the contract. */
export const OMISSION_NOTE =
  'Missing values are omitted. Pass verbose:true to include present empty/default/internal fields.'

/** Per-result size ceiling (characters of serialized JSON). */
export const MAX_RESULT_CHARS = 20_000
const MIN_CAPPED_ITEMS = 1
const FIRST_PAGE_ITEM_INDEX = 0
const EMPTY_ROLLUP_TOTAL = 0
const MCP_NUMERIC_FALSE = 0

/*
 * Every key any issue-returning tool can emit (get_issue's full shape ∪ list items ∪ the
 * derived `ref`/`type`/`updated`). `fields` is checked against this so a typo is a
 * validation error rather than an omitted field.
 */
export const ISSUE_FIELD_NAMES = [
  'ref',
  'type',
  'updated',
  'id',
  'workspace_id',
  'project_id',
  'number',
  'title',
  'body',
  'bodyTruncated',
  'status',
  'priority',
  'assignee_id',
  'assignee_name',
  'labels',
  'parent_id',
  'type_id',
  'status_id',
  'status_category',
  'sprint_id',
  'created_by_id',
  'author_kind',
  'created_at',
  'updated_at',
  'completed_at',
  'needs_audit',
  'project_key',
  'project_name',
  'type_key',
  'type_name',
  'status_key',
  'status_name',
  'rollup',
  'links',
  'customFields',
  'url',
] as const

export const VIEW_FIELDS_PROPS = {
  ...fieldsInOrder([
    [
      'view',
      fieldsInOrder([
        ['type', 'string'],
        ['enum', ['summary', 'full']],
        [
          'description',
          [
            'summary = {ref,title,status,priority,type,parent?,assignee?,updated} per issue; ',
            'full (default) = the compact detailed view.',
          ].join(''),
        ],
      ]),
    ],
    [
      'verbose',
      fieldsInOrder([
        ['type', 'boolean'],
        ['description', 'Include normally-omitted empty/default/internal fields (default false)'],
      ]),
    ],
    [
      'fields',
      fieldsInOrder([
        ['type', ['array', 'string']],
        ['items', { type: 'string' }],
        [
          'description',
          'Return only these fields (array, or comma-separated string). Missing values are omitted; ' +
            'present empty values, false, and zero are returned. Unknown names are rejected.',
        ],
      ]),
    ],
  ]),
} as const

const IssueFieldName = Schema.Literals(ISSUE_FIELD_NAMES)
const StringArray = Schema.Array(Schema.String)
const IssueFieldList = Schema.Array(IssueFieldName).check(Schema.isMaxLength(ISSUE_FIELD_NAMES.length))

type StringList = typeof StringArray.Type

const IssueFieldSelection = Schema.Union([Schema.String, StringArray]).pipe(
  Schema.decodeTo(
    StringArray,
    SchemaTransformation.transform<StringList, string | StringList>({
      decode: (csv) =>
        (Predicate.isString(csv) ? csv.split(',') : csv)
          .map((entry) => entry.trim())
          .filter((entry) => String.isNonEmpty(entry)),
      encode: (fields) => fields,
    }),
  ),
  Schema.decodeTo(IssueFieldList),
)

export const ShapeOptsFields = fieldsInOrder([
  [
    'view',
    Schema.optionalKey(
      Schema.Literals(['summary', 'full']).annotate({
        description:
          'summary = {ref,title,status,priority,type,parent?,assignee?,updated} per issue; ' +
          'full (default) = the compact detailed view.',
      }),
    ),
  ],
  [
    'verbose',
    Schema.optionalKey(
      Schema.Boolean.annotate({
        description: 'Include normally-omitted empty/default/internal fields (default false)',
      }),
    ),
  ],
  [
    'fields',
    Schema.optionalKey(
      IssueFieldSelection.annotate({
        description:
          'Return only these fields (array, or comma-separated string). Missing values are omitted; ' +
          'present empty values, false, and zero are returned. Unknown names are rejected.',
      }),
    ),
  ],
])

const ShapeOptsSchema = Schema.Struct(ShapeOptsFields)
const decodeShapeOpts = Schema.decodeUnknownResult(ShapeOptsSchema)

export type ShapeOpts = typeof ShapeOptsSchema.Type

/**
 * Pulls the MCP-only view/verbose/fields options out of the raw tool input before it
 * reaches the (`.strict()`) service schema, validating them first.
 *
 * @param {Readonly<Record<string, unknown>>} input The MCP argument object with unvalidated shaping fields.
 * @returns {{rest: Record<string, unknown>} & ShapeOpts} The validated shaping options and remaining service input.
 */
export const splitShapeOpts = function splitShapeOpts(
  input: Readonly<Record<string, unknown>>,
): { rest: Record<string, unknown> } & ShapeOpts {
  const { view, verbose, fields, ...rest } = input
  const entries: FieldEntries = [
    ['view', view],
    ['verbose', verbose],
    ['fields', fields],
  ]
  const raw: Record<string, unknown> = Object.fromEntries(
    entries.filter(([, value]) => Option.isSome(Option.fromUndefinedOr(value))),
  )
  const result = decodeShapeOpts(raw)
  if (Result.isFailure(result)) {
    throw ValidationError.fromSchemaError(result.failure)
  }
  return { rest, ...result.success }
}

const isEmptyArray = function isEmptyArray(value: unknown): boolean {
  return globalThis.Array.isArray(value) && Array.isArrayEmpty(value)
}

const parseLabels = function parseLabels(value: unknown): string[] | undefined {
  if (globalThis.Array.isArray(value)) {
    return value.filter((label) => Predicate.isString(label))
  }
  if (!Predicate.isString(value)) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(value)
    return globalThis.Array.isArray(parsed) ? parsed.filter((label) => Predicate.isString(label)) : undefined
  } catch {
    return undefined
  }
}

const isZeroRollup = function isZeroRollup(value: unknown): boolean {
  return Predicate.isObjectOrArray(value) && Reflect.get(value, 'total') === EMPTY_ROLLUP_TOTAL
}

const EMPTY_TEXT_DEFAULT_KEYS = ['sprint_id', 'parent_id', 'completed_at', 'author_kind', 'status_category'] as const

/*
 * Internal ids a caller never needs: the workspace is the URL, the project is in `ref`,
 * type/status are named by `type`/`status`, and the author is in `author_kind`.
 */
const INTERNAL_ID_KEYS = ['workspace_id', 'project_id', 'type_id', 'status_id', 'created_by_id'] as const

// Name/key duplicates of things kept elsewhere: `ref` carries project_key + number,
// `type` carries type_key, and `status` carries the state.
const DUPLICATE_KEYS = ['project_key', 'project_name', 'type_key', 'type_name', 'status_key', 'status_name'] as const

/**
 * Derive a reference such as `PROJ-42` from the joined project key and issue number.
 *
 * @param {Record<string, unknown>} issue The raw issue row.
 * @returns {string | undefined} The reference when the row contains both required fields.
 */
const refOf = function refOf(issue: Record<string, unknown>): string | undefined {
  return Predicate.isString(issue.project_key) && Predicate.isNumber(issue.number)
    ? `${issue.project_key}-${issue.number}`
    : undefined
}

const presentFields = (entries: FieldEntries): Record<string, unknown> =>
  Object.fromEntries(entries.filter(([, value]) => Predicate.isNotNullish(value)))

/**
 * Select the fields needed to triage and address an issue in the summary view.
 *
 * @param {Record<string, unknown>} issue The raw issue row, including any requested body preview.
 * @returns {Record<string, unknown>} The summary fields, including a reference or ID when available.
 */
const summarize = function summarize(issue: Record<string, unknown>): Record<string, unknown> {
  const ref = refOf(issue)
  const bodyTruncated = Boolean(issue.bodyTruncated)
  return presentFields([
    Predicate.isNotNullish(ref) && String.isNonEmpty(ref) ? ['ref', ref] : ['id', issue.id],
    ['title', issue.title],
    ['status', issue.status],
    ['priority', issue.priority],
    ['type', issue.type_key],
    // Until refs are available on parents (PROJ-890) this is the parent's id.
    ['parent', issue.parent_id],
    ['assignee', issue.assignee_name ?? issue.assignee_id],
    ['updated', issue.updated_at],
    // PROJ-892: present only when the caller asked for a body preview (bodyChars).
    ['body', Predicate.isString(issue.body) ? issue.body : undefined],
    ['bodyTruncated', bodyTruncated || undefined],
  ])
}

const selectIssueFields = function selectIssueFields(
  issue: Record<string, unknown>,
  fields: NonNullable<ShapeOpts['fields']>,
  ref: string | undefined,
): Record<string, unknown> {
  const source: Record<string, unknown> = {
    ...issue,
    ref,
    type: issue.type_key,
    updated: issue.updated_at,
  }
  const entries = fields.map((field) => [field, Object.hasOwn(source, field) ? source[field] : undefined] as const)
  return presentFields(entries)
}

const withoutMissingFields = (issue: Record<string, unknown>): Record<string, unknown> =>
  presentFields(Object.entries(issue))

const omitEmptyIssueFields = function omitEmptyIssueFields(out: Record<string, unknown>): void {
  if (isEmptyArray(out.links)) {
    delete out.links
  }
  if (isZeroRollup(out.rollup)) {
    delete out.rollup
  }
  if (isEmptyArray(out.customFields)) {
    delete out.customFields
  }
  if (!Predicate.isNotNullish(out.assignee_id)) {
    delete out.assignee_id
    delete out.assignee_name
  }
  if (out.needs_audit === false || out.needs_audit === MCP_NUMERIC_FALSE) {
    delete out.needs_audit
  }
}

const shapeFullIssue = function shapeFullIssue(
  issue: Record<string, unknown>,
  ref: string | undefined,
): Record<string, unknown> {
  const out = withoutMissingFields(issue)
  if (Predicate.isNotNullish(ref) && String.isNonEmpty(ref)) {
    out.ref = ref
  }
  if (Predicate.isNotNullish(issue.type_key)) {
    out.type = issue.type_key
  }
  const labels = parseLabels(out.labels)
  if (labels && Array.isArrayNonEmpty(labels)) {
    out.labels = labels
  } else {
    delete out.labels
  }
  omitEmptyIssueFields(out)
  const emptyDefaults = EMPTY_TEXT_DEFAULT_KEYS.filter((key) => {
    const value = out[key]
    return Predicate.isString(value) && String.isEmpty(value)
  })
  const compacted = Struct.omit(out, [...INTERNAL_ID_KEYS, ...DUPLICATE_KEYS, ...emptyDefaults])
  /*
   * `status` is the legacy enum; a custom workflow status (e.g. "qa" within in_progress)
   * is only distinguishable by its key, so keep it whenever it adds information.
   */
  if (Predicate.isString(issue.status_key) && issue.status_key !== issue.status) {
    compacted.status_key = issue.status_key
  }
  return compacted
}

/**
 * One serializer for every issue the MCP surface returns.
 *
 * - `fields`: an allowlist, excluding requested keys with no value.
 * - `verbose`: the full service shape, excluding missing values.
 * - `view:"summary"`: the compact triage shape.
 * - otherwise (`full`, the default): drops missing/empty/false defaults and internal ids,
 *   parses `labels` to an array, and adds `ref` and `type`.
 *
 * @param {Record<string, unknown>} issue The raw issue result from the service.
 * @param {ShapeOpts} [opts] The requested field allowlist, verbose mode or named view.
 * @returns {Record<string, unknown>} The issue in the requested MCP response shape.
 */
export const shapeIssue = function shapeIssue(
  issue: Record<string, unknown>,
  opts?: ShapeOpts,
): Record<string, unknown> {
  const ref = refOf(issue)
  if (opts?.fields && Array.isReadonlyArrayNonEmpty(opts.fields)) {
    return selectIssueFields(issue, opts.fields, ref)
  }
  if (opts?.verbose === true) {
    return withoutMissingFields(issue)
  }
  if (opts?.view === 'summary') {
    return summarize(issue)
  }

  return shapeFullIssue(issue, ref)
}

type Page<Item> = { items: Item[]; next?: string } & Record<string, unknown>

/**
 * Assemble the shared MCP list response shape.
 *
 * @param {T[]} items The rows on this page.
 * @param {string | number} [next] The cursor for the following page, when available.
 * @param {Record<string, unknown>} [extra] Additional fields supplied by the tool.
 * @returns {Page<T>} The list response with a string cursor when present.
 */
export const toPage = function toPage<T>(items: T[], next?: string | number, extra?: Record<string, unknown>): Page<T> {
  return { items, ...(Predicate.isNotNullish(next) ? { next: globalThis.String(next) } : undefined), ...extra }
}

interface CapInput {
  items: unknown[]
  next?: string
  truncated?: unknown
  hint?: unknown
}

type CappedPage<P extends CapInput> =
  | P
  | (Omit<P, 'items' | 'next' | 'truncated' | 'hint'> & {
      items: P['items'][number][]
      next?: string
      truncated: true
      hint?: P['hint'] | string
    })

interface PageCut {
  kept: number
  next?: string
}

interface PageCapOptions {
  max?: number
  cursorOf?: (index: number) => string | undefined
  /** Whether the page may end after `kept` items (e.g. not mid-way through one timestamp). */
  canCutAt?: (kept: number) => boolean
}

const resumeCursor = (cursor: string | undefined): string | undefined =>
  Predicate.isNotNullish(cursor) && String.isNonEmpty(cursor) ? cursor : undefined

const cursorChars = (next: string): number => JSON.stringify({ next }).length - '{}'.length + ','.length

const findPageCut = (
  items: unknown[],
  availableChars: number,
  opts: PageCapOptions | undefined,
): Option.Option<PageCut> => {
  const initial = { itemChars: 0, best: Option.none<PageCut>() }
  return Iterable.reduce(items, initial, (prefix, item, index) => {
    // Tool rows are JSON data. A singleton array measures escaping and omitted elements as on the wire.
    const separator = index === FIRST_PAGE_ITEM_INDEX ? '' : ','
    const itemChars = prefix.itemChars + JSON.stringify([item]).length - '[]'.length + separator.length
    const kept = Number.increment(index)
    const next = resumeCursor(opts?.cursorOf?.(index))
    const pageChars = Predicate.isNullish(next) ? itemChars : itemChars + cursorChars(next)
    const fits = pageChars <= availableChars && (opts?.canCutAt?.(kept) ?? true)
    return { itemChars, best: fits ? Option.some({ kept, next }) : prefix.best }
  }).best
}

/**
 * Keeps a `{items, ...}` result under `max` serialized chars by dropping trailing items,
 * so the JSON is never cut mid-document. `truncated:true` marks that it happened.
 *
 * `cursorOf(i)` returns the cursor that resumes after item `i`; when a tool has no such
 * cursor the result carries a `hint` to lower `limit` or narrow the filters instead, and
 * any pre-existing `next` is dropped (it would skip the items that were cut).
 *
 * @param {P} page The uncapped page, including any tool-specific fields and next cursor.
 * @param {PageCapOptions} [opts]
 * The size ceiling, cursor lookup for the last kept item and optional safe-cut check.
 * @returns {CappedPage<P>} The original page or its truncated wire representation.
 */
export const capPage = function capPage<P extends CapInput>(page: P, opts?: PageCapOptions): CappedPage<P> {
  const max = opts?.max ?? MAX_RESULT_CHARS
  if (Array.isArrayEmpty(page.items) || JSON.stringify(page).length <= max) {
    return page
  }

  const { items, next: _next, truncated: _truncated, hint, ...metadata } = page
  const priorHint = Object.hasOwn(page, 'hint') && Predicate.isNotNullish(hint) ? { hint } : undefined
  const outputHint = opts?.cursorOf
    ? priorHint
    : { hint: `Result capped at ${max} chars; lower limit or narrow the filters.` }
  const build = ({ kept, next }: PageCut): CappedPage<P> => ({
    items: Array.take<P['items'][number]>(items, kept),
    ...metadata,
    truncated: true,
    ...(Predicate.isNotNullish(next) ? { next } : undefined),
    ...outputHint,
  })

  const headerChars = JSON.stringify(build({ kept: 0 })).length
  const best = findPageCut(items, max - headerChars, opts)
  if (Option.isSome(best)) {
    return build(best.value)
  }
  /*
   * Back off to a cut the tool says is resumable. If none exists (e.g. every event shares
   * one second), an over-cap page is better than a cursor that silently skips items.
   */
  if (opts?.canCutAt?.(MIN_CAPPED_ITEMS) === false) {
    return page
  }
  const firstCursor = resumeCursor(opts?.cursorOf?.(FIRST_PAGE_ITEM_INDEX))
  return build({ kept: MIN_CAPPED_ITEMS, next: firstCursor })
}
