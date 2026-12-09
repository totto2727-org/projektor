import { Array, DateTime, Iterable, Predicate, Schema } from 'effect'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { nativeErrorMessageOr } from '#contracts/error-message.ts'
import { decodeStrictWith } from '#contracts/inputs/common.ts'
import { WikiFrontmatterSchema } from '#contracts/inputs/wiki.ts'
import type { PatchWikiPageInput, WikiFrontmatterInput } from '#contracts/inputs/wiki.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { MILLISECONDS_PER_SECOND, parseDateMilliseconds } from '#contracts/time.ts'

import { ValidationError, validationIssues } from './errors.ts'

/*
 * PROJ-488 (R6): matches a leading `---\n<yaml>\n---\n` block, the standard frontmatter
 * convention. CRLF-tolerant since pages can be edited from any client. A page with no
 * leading `---` line has no frontmatter at all (not an error — frontmatter is optional).
 */
const FRONTMATTER_RE = /^---\r?\n(?<yaml>[\s\S]*?)\r?\n---\r?\n?/u

export interface WikiFrontmatterMeta {
  type?: string
  tags: string[]
  status?: string
  verifiedAt?: number
  verifiedBy?: string
  owners: string[]
  verifyInterval?: number
  isTemplate: boolean
}

/*
 * YAML 1.1 (what the `yaml` package parses by default) auto-converts an unquoted
 * `verified_at: 2026-01-01`-shaped scalar into a JS Date — Zod's z.number() would reject
 * that outright, so normalize before validation. A plain number is treated as an
 * already-unix-seconds value (matching this repo's timestamp convention); a string is
 * parsed as an ISO date. The caller reports unsupported values and unparseable strings as validation issues.
 */
const normalizeVerifiedAt = function normalizeVerifiedAt(value: unknown): number | undefined | { issue: string } {
  if (Predicate.isNullish(value)) {
    return undefined
  }
  if (value instanceof Date) {
    return Math.floor(value.getTime() / MILLISECONDS_PER_SECOND)
  }
  if (Predicate.isNumber(value)) {
    return Math.floor(value)
  }
  if (Predicate.isString(value)) {
    const parsed = parseDateMilliseconds(value)
    if (Number.isNaN(parsed)) {
      return { issue: `verified_at is not a valid date: '${value}'` }
    }
    return Math.floor(parsed / MILLISECONDS_PER_SECOND)
  }
  return { issue: 'verified_at must be a date or a unix-seconds number' }
}

const parseFrontmatterYaml = function parseFrontmatterYaml(yamlBlock: string): unknown {
  try {
    return parseYaml(yamlBlock)
  } catch {
    /*
     * Never interpolate the third-party YAML parser's own exception message —
     * it can describe internal parser state, not just the caller's input.
     */
    throw new ValidationError(validationIssues(['Invalid YAML frontmatter']))
  }
}

const normalizeFrontmatterRecord = function normalizeFrontmatterRecord(raw: object): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...raw }
  if ('verified_at' in normalized) {
    const verifiedAt = (() => {
      try {
        return normalizeVerifiedAt(normalized.verified_at)
      } catch (caughtError) {
        throw new ValidationError(validationIssues([nativeErrorMessageOr(caughtError, String)]))
      }
    })()
    if (Predicate.isObject(verifiedAt)) {
      throw new ValidationError(validationIssues([verifiedAt.issue]))
    }
    normalized.verified_at = verifiedAt
  }
  return normalized
}

/*
 * PROJ-488: parses+validates the optional frontmatter block out of a wiki page's raw
 * `content`. `content` itself is left untouched — frontmatter is denormalized into
 * columns purely for filtering; the canonical markdown (frontmatter included) keeps
 * round-tripping through create/update/revisions/diff exactly as before this feature.
 * Invalid YAML or a frontmatter value that fails schema validation throws a
 * ValidationError — this is intentionally never silently ignored or coerced.
 * An empty `---\n---\n` block parses to null/undefined — treat as "no frontmatter"
 * rather than an error, since it's an easy no-op state to end up in when editing.
 * Anything else that isn't a plain mapping (a list, a scalar) is a genuine error.
 */
const requireFrontmatterMapping = function requireFrontmatterMapping(
  raw: unknown,
): Record<string, unknown> | undefined {
  if (Predicate.isNullish(raw)) {
    return undefined
  }
  if (!Predicate.isObject(raw)) {
    throw new ValidationError(
      validationIssues(['Frontmatter must be a YAML mapping (key: value pairs), not a list or scalar']),
    )
  }
  return raw
}

const decodeWikiFrontmatter = Schema.decodeUnknownResult(WikiFrontmatterSchema, { onExcessProperty: 'error' })

const toFrontmatterMeta = function toFrontmatterMeta(data?: WikiFrontmatterInput): WikiFrontmatterMeta {
  return fieldsInOrder([
    ['type', data?.type],
    ['tags', data?.tags ? [...data.tags] : []],
    ['status', data?.status],
    ['verifiedAt', data?.verified_at],
    ['verifiedBy', data?.verified_by],
    ['owners', data?.owners ? [...data.owners] : []],
    ['verifyInterval', data?.verify_interval],
    ['isTemplate', data?.template ?? false],
  ])
}

export const parseWikiFrontmatter = function parseWikiFrontmatter(content: string): WikiFrontmatterMeta {
  const match = FRONTMATTER_RE.exec(content)
  if (!match?.groups) {
    return toFrontmatterMeta()
  }

  const raw = requireFrontmatterMapping(parseFrontmatterYaml(match.groups.yaml))
  if (Predicate.isNullish(raw)) {
    return toFrontmatterMeta()
  }

  const normalized = normalizeFrontmatterRecord(raw)
  return toFrontmatterMeta(decodeStrictWith(decodeWikiFrontmatter, normalized))
}

/*
 * PROJ-491 (R9): strips the `template: true` frontmatter key when seeding a new page's
 * content from a template page — a page created FROM a template is not itself a template
 * unless the author explicitly adds the flag back. Every other frontmatter key (type,
 * tags, status, ...) carries over untouched. If stripping leaves no frontmatter keys at
 * all, the block is dropped entirely rather than left as an empty `---\n---\n` shell.
 */
export const stripTemplateFlag = function stripTemplateFlag(content: string): string {
  const match = FRONTMATTER_RE.exec(content)
  if (!match?.groups) {
    return content
  }
  const rest = content.slice(match[0].length)

  const raw: unknown = parseYaml(match.groups.yaml)
  if (!Predicate.isObject(raw) || !('template' in raw)) {
    return content
  }
  const { template: _template, ...remaining } = raw
  if (Array.isArrayEmpty(Object.keys(remaining))) {
    return rest
  }

  const yamlText = stringifyYaml(remaining).trimEnd()
  return `---\n${yamlText}\n---\n${rest}`
}

const editableFrontmatterRecord = function editableFrontmatterRecord(
  yamlBlock: string | undefined,
): Record<string, unknown> | undefined {
  if (Predicate.isNullish(yamlBlock)) {
    return undefined
  }
  const parsed: unknown = parseYaml(yamlBlock)
  return Predicate.isObject(parsed) ? parsed : undefined
}

export const setWikiFrontmatterFields = function setWikiFrontmatterFields(
  content: string,
  { values, remove }: Pick<Extract<PatchWikiPageInput, { op: 'set_frontmatter' }>, 'values' | 'remove'>,
): string {
  const match = FRONTMATTER_RE.exec(content)
  const rest = match ? content.slice(match[0].length) : content

  const raw = editableFrontmatterRecord(match?.groups?.yaml)
  const entries = raw && Object.entries(raw)
  const fields = new Map(entries)
  if (values) {
    Iterable.forEach(Object.entries(values), ([key, value]) => {
      if (Predicate.isNotNullish(value)) {
        fields.set(key, value)
      }
    })
  }
  Iterable.forEach(remove ?? [], (key) => {
    fields.delete(key)
  })

  if (Iterable.isEmpty(fields)) {
    return entries && Array.isArrayEmpty(entries) ? content : rest
  }

  const yamlText = stringifyYaml(Object.fromEntries(fields)).trimEnd()
  return `---\n${yamlText}\n---\n${rest}`
}

export const stampWikiFrontmatterVerification = function stampWikiFrontmatterVerification(
  content: string,
  verifiedAtSeconds: number,
  verifiedBy: string,
): string {
  const match = FRONTMATTER_RE.exec(content)
  const rest = match ? content.slice(match[0].length) : content

  const raw = {
    ...editableFrontmatterRecord(match?.groups?.yaml),
    verified_at: DateTime.formatIso(DateTime.fromEpochSeconds(verifiedAtSeconds)),
    verified_by: verifiedBy,
  }
  const yamlText = stringifyYaml(raw).trimEnd()
  return `---\n${yamlText}\n---\n${rest}`
}
