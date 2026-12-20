import { Array, Predicate, Result, Schema, String } from 'effect'
import { McpSchema } from 'effect/ai'
import { SecureRandom } from 'effect/crypto'
import { CorePublicError } from 'projektor/core-client'

import { ConflictError, NotFoundError, ValidationError, isServiceError, validationIssues } from '#contracts/errors.ts'
import type { ServiceError, ValidationIssuesOutput } from '#contracts/errors.ts'
import { hostDiagnostics } from '#contracts/host-diagnostics.ts'
import { HTTP_INTERNAL_SERVER_ERROR } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

const MCP_SERVER_ERROR_CODE = -32_000

const ValidationMessages = Schema.Array(Schema.String)
const ValidationFieldErrors = Schema.Record(Schema.String, ValidationMessages)

const validationIssueFields = fieldsInOrder([
  ['formErrors', ValidationMessages],
  ['fieldErrors', Schema.optionalKey(ValidationFieldErrors)],
])

const ValidationIssues = Schema.Struct(validationIssueFields)

const decodeValidationIssues = Schema.decodeUnknownResult(ValidationIssues)

const readValidationIssues = (details: unknown): ValidationIssuesOutput | undefined => {
  const parsed = decodeValidationIssues(details)
  if (Result.isFailure(parsed)) {
    return undefined
  }
  const { formErrors, fieldErrors } = parsed.success
  const mutableFields = Predicate.isNullish(fieldErrors)
    ? undefined
    : Object.fromEntries(Object.entries(fieldErrors).map(([key, messages]) => [key, [...messages]]))
  return validationIssues([...formErrors], mutableFields)
}

const rpcErrorWithData = function rpcErrorWithData(
  code: number,
  message: string,
  data: unknown,
): { code: number; message: string; data: unknown } {
  return fieldsInOrder([
    ['code', code],
    ['message', message],
    ['data', data],
  ])
}

const MAX_DETAIL_VALUE_CHARS = 80
const MAX_DETAIL_SUMMARY_CHARS = 300

const truncate = function truncate(text: string, max: number): string {
  return text.length > max ? `${String.takeLeft(text, max)}…` : text
}

const renderDetailValue = function renderDetailValue(value: unknown): string {
  if (globalThis.Array.isArray(value)) {
    return value.join(', ')
  }
  return Predicate.isString(value) ? value : JSON.stringify(value)
}

/*
 * Not every MCP host surfaces the JSON-RPC 2.0 `error.data` member to the calling
 * model — many render only `code`/`message`. `data` stays the primary, complete
 * machine-readable channel, but a bounded human-readable summary is folded into
 * `message` too so an agent without `data` access isn't left blind to *why* a
 * structured error (conflict diff, ambiguous headings, ...) happened.
 */
const summarizeDetails = function summarizeDetails(details: Record<string, unknown>): string {
  const summary = Object.entries(details)
    .map(([key, value]) => {
      const rendered = renderDetailValue(value)
      return `${key}: ${truncate(rendered, MAX_DETAIL_VALUE_CHARS)}`
    })
    .join('; ')
  return truncate(summary, MAX_DETAIL_SUMMARY_CHARS)
}

const hasDetails = function hasDetails(details: Record<string, unknown> | undefined): boolean {
  return Predicate.isNotNullish(details) && Array.isArrayNonEmpty(Object.keys(details))
}

/*
 * Same bounded-summary treatment as NotFoundError/ConflictError's `details`, but for
 * ValidationError's flattened `issues` shape (formErrors + fieldErrors) instead of
 * a flat details object.
 */
const summarizeIssues = function summarizeIssues(issues: ValidationIssuesOutput): string {
  const parts: string[] = [
    ...(Array.isArrayNonEmpty(issues.formErrors)
      ? [truncate(issues.formErrors.join(', '), MAX_DETAIL_VALUE_CHARS)]
      : []),
    ...(Predicate.isNullish(issues.fieldErrors)
      ? []
      : Object.entries(issues.fieldErrors).map(
          ([field, messages]) => `${field}: ${truncate(messages.join(', '), MAX_DETAIL_VALUE_CHARS)}`,
        )),
  ]
  return truncate(parts.join('; '), MAX_DETAIL_SUMMARY_CHARS)
}

/*
 * PROJ-508/PROJ-523: surface the schema issue detail (formErrors/fieldErrors) via the
 * JSON-RPC 2.0 `error.data` member instead of dropping it. This covers ordinary
 * schema-validation failures and hand-thrown ValidationErrors alike (e.g.
 * patch_wiki_page's ambiguous-heading case), so an MCP agent can always read back
 * *why* its params were rejected, not just that they were. A bounded summary is also
 * folded into `message` — same fallback as NotFoundError/ConflictError below — for MCP
 * hosts that don't surface `data`.
 */
const toMcpValidationError = function toMcpValidationError(issues: ValidationIssuesOutput): {
  code: number
  message: string
  data?: unknown
} {
  if (!Array.isArrayNonEmpty(issues.formErrors) && Predicate.isNullish(issues.fieldErrors)) {
    return rpcErrorWithData(McpSchema.INVALID_PARAMS_ERROR_CODE, 'Invalid params', issues)
  }
  return rpcErrorWithData(McpSchema.INVALID_PARAMS_ERROR_CODE, `Invalid params (${summarizeIssues(issues)})`, issues)
}

/*
 * PROJ-490 / PROJ-508 / PROJ-484: structured details (e.g. patch_wiki_page's
 * currentHeadings, or wiki's currentRevisionId + diff) travel in `data` — the proper
 * JSON-RPC 2.0 channel — rather than JSON-encoded into `message`. A bounded summary is
 * also folded into `message` as a fallback for MCP hosts that don't surface `data`.
 */
const toMcpServiceErrorWithDetails = function toMcpServiceErrorWithDetails(
  message: string,
  details?: Record<string, unknown>,
): { code: number; message: string; data?: unknown } {
  if (Predicate.isNullish(details) || !Array.isArrayNonEmpty(Object.keys(details))) {
    return { code: -32_000, message }
  }
  return rpcErrorWithData(MCP_SERVER_ERROR_CODE, `${message} (${summarizeDetails(details)})`, details)
}

export const toMcpError = function toMcpError(
  err: unknown,
  requestId: string,
): { code: number; message: string; data?: unknown } {
  if (err instanceof CorePublicError && err.status < HTTP_INTERNAL_SERVER_ERROR) {
    if (err.kind === 'validation') {
      const issues = readValidationIssues(err.details)
      if (Predicate.isNotNullish(issues)) {
        return toMcpValidationError(issues)
      }
    }
    return toMcpServiceErrorWithDetails(err.message, err.details)
  }
  if (isServiceError(err)) {
    if (err.kind === 'validation') {
      return toMcpValidationError(err.issues)
    }
    if (err.kind === 'not_found' || err.kind === 'conflict') {
      return toMcpServiceErrorWithDetails(err.message, err.details)
    }
    if (err.kind === 'forbidden') {
      return { code: -32_000, message: err.message }
    }
    hostDiagnostics.error(`[mcp] unhandled ServiceError kind (request ${requestId}):`, err.kind, err)
  } else {
    hostDiagnostics.error(`[mcp] unhandled error in tools/call (request ${requestId}):`, err)
  }
  return rpcErrorWithData(MCP_SERVER_ERROR_CODE, `Internal error (request: ${requestId})`, { requestId })
}

export const publicMcpFailure = function publicMcpFailure(error: unknown): ReturnType<typeof toMcpError> {
  return toMcpError(error, SecureRandom.uuidV4Unsafe())
}

/*
 * ---------------------------------------------------------------------------
 * PROJ-893: tool execution failures are tool *results* (`isError: true`), not JSON-RPC
 * protocol errors. The MCP spec puts them there so the model sees the failure and can
 * self-correct; a client only MAY show a protocol error to the model. JSON-RPC errors
 * (toMcpError above) stay reserved for protocol faults — parse error, invalid request,
 * method not found, unknown tool — and for an unexpected internal failure, whose
 * message must never carry anything but a request id.
 *
 * The code set is the kinds services already throw (services/errors.ts: PROJ-878's
 * not_found / forbidden / conflict / validation / payload_too_large) plus rate_limited,
 * which the request-limiter work (PROJ-899) will produce. Scope denials are neither: they
 * stay an HTTP 403 with a WWW-Authenticate challenge (PROJ-651), handled in routes/mcp.ts.
 * ---------------------------------------------------------------------------
 */

export type ToolErrorCode = 'not_found' | 'forbidden' | 'conflict' | 'validation' | 'payload_too_large' | 'rate_limited'

export interface ToolErrorBody {
  code: ToolErrorCode
  message: string
  /** Per-field problems, for `validation`. */
  fields?: Record<string, string[]>
  /** A concrete next step the model can take. */
  hint?: string
  /** Structured extras a service attached (a wiki conflict diff, the current headings, …). */
  details?: Record<string, unknown>
}

export interface ToolErrorResult {
  content: { type: 'text'; text: string }[]
  isError: true
}

export interface ToolErrorContext {
  /** The tool that was called — hints name the tool that would have found the thing. */
  toolName?: string
  /** The caller's effective role, so a `forbidden` hint can say what is missing. */
  role?: string
}

export const toolErrorResult = function toolErrorResult(error: ToolErrorBody): ToolErrorResult {
  return {
    content: [
      fieldsInOrder([
        ['type', 'text'],
        ['text', JSON.stringify({ error })],
      ]),
    ],
    isError: true,
  }
}

const pickNotFoundHint = function pickNotFoundHint(subject: string): string | undefined {
  if (subject.includes('wiki') || subject.includes('page')) {
    return 'Wiki pages are addressed by slug. Use search_wiki or wiki_tree to find one.'
  }
  if (subject.includes('agent session') || subject.includes('session')) {
    return 'Sessions come from register_agent; an ended session no longer exists to call.'
  }
  if (subject.includes('issue')) {
    return 'Refs look like PROJ-42 (project key + number). Use search_issues to find one.'
  }
  if (subject.includes('project')) {
    return 'Projects are addressed by UUID or key (e.g. PROJ). Use list_projects to see them.'
  }
  return undefined
}

const notFoundHint = function notFoundHint(message: string, toolName: string | undefined): string {
  // The message says what was missing; the tool name is only a fallback (claim_issue's
  // "Agent session not found" must not be read as an issue miss).
  const fromMessage = pickNotFoundHint(message.toLowerCase())
  if (Predicate.isNotNullish(fromMessage) && String.isNonEmpty(fromMessage)) {
    return fromMessage
  }
  return (
    pickNotFoundHint((toolName ?? '').toLowerCase()) ??
    'Check the id or ref. Use the matching search_ or list_ tool to look it up.'
  )
}

const conflictHint = function conflictHint(message: string, details: Record<string, unknown> | undefined): string {
  if (details && 'currentRevisionId' in details) {
    return 'The page changed since you read it. Re-read it with get_wiki_page, then apply your change with patch_wiki_page.'
  }
  if (/wip limit/iu.test(message)) {
    return 'Finish or release one of the issues listed as currently held, then claim again.'
  }
  return "Someone else's change got there first. Re-read the current state and retry."
}

const validationToolError = (message: string, fields: ValidationIssuesOutput['fieldErrors']): ToolErrorResult =>
  toolErrorResult({
    code: 'validation',
    message,
    ...(Predicate.isNotNullish(fields)
      ? { fields, hint: `Fix ${Object.keys(fields).join(', ')} and retry.` }
      : undefined),
  })

const missingRequiredFields = function missingRequiredFields(
  fieldErrors: ValidationIssuesOutput['fieldErrors'],
): string[] {
  if (Predicate.isNullish(fieldErrors)) {
    return []
  }
  const entries = Object.entries(fieldErrors)
  if (
    Array.isArrayNonEmpty(entries) &&
    entries.every(([, messages]) => Array.isArrayNonEmpty(messages) && messages.every((msg) => msg === 'Missing key'))
  ) {
    return entries.map(([field]) => field)
  }
  return []
}

const validationMessage = function validationMessage(issues: ValidationIssuesOutput): string {
  const { formErrors, fieldErrors } = issues
  const missing = missingRequiredFields(fieldErrors)
  if (Array.isArrayNonEmpty(formErrors)) {
    return formErrors.join('; ')
  }
  if (Array.isArrayNonEmpty(missing)) {
    return `Missing required argument(s): ${missing.join(', ')}`
  }
  return 'Invalid arguments'
}

/**
 * Convert a known validation failure into an MCP tool error result.
 *
 * @param {ValidationError} err The validation failure with form and field errors.
 * @returns {ToolErrorResult} The validation error and available recovery details.
 */
export const toValidationToolError = function toValidationToolError(err: ValidationError): ToolErrorResult {
  return validationToolError(validationMessage(err.issues), err.issues.fieldErrors)
}

const serviceToolError = function serviceToolError(
  err: CorePublicError | ServiceError,
  ctx: ToolErrorContext | undefined,
): ToolErrorResult | undefined {
  switch (err.kind) {
    case undefined: {
      return undefined
    }
    case 'not_found': {
      const details = err instanceof CorePublicError || err instanceof NotFoundError ? err.details : undefined
      return toolErrorResult({
        ...fieldsInOrder([
          ['code', 'not_found'],
          ['message', err.message],
          ['hint', notFoundHint(err.message, ctx?.toolName)],
        ]),
        ...(hasDetails(details) ? { details } : undefined),
      })
    }
    case 'forbidden': {
      return toolErrorResult(
        fieldsInOrder([
          ['code', 'forbidden'],
          ['message', err.message],
          [
            'hint',
            isNonEmptyText(ctx?.role)
              ? `Your workspace role is ${ctx.role}; this may need a higher workspace or project role (members write, admins and owners manage).`
              : 'Your role does not allow this; members write, admins and owners manage.',
          ],
        ]),
      )
    }
    case 'conflict': {
      const details = err instanceof CorePublicError || err instanceof ConflictError ? err.details : undefined
      return toolErrorResult({
        ...fieldsInOrder([
          ['code', 'conflict'],
          ['message', err.message],
          ['hint', conflictHint(err.message, details)],
        ]),
        ...(hasDetails(details) ? { details } : undefined),
      })
    }
    case 'payload_too_large': {
      return toolErrorResult(
        fieldsInOrder([
          ['code', 'payload_too_large'],
          ['message', err.message],
          ['hint', 'Send less data, or split it across several calls.'],
        ]),
      )
    }
    default: {
      return undefined
    }
  }
}

const coreToolError = function coreToolError(
  err: CorePublicError,
  ctx: ToolErrorContext | undefined,
): ToolErrorResult | undefined {
  if (err.status >= HTTP_INTERNAL_SERVER_ERROR) {
    return undefined
  }
  if (err.kind !== 'validation') {
    return serviceToolError(err, ctx)
  }
  const issues = readValidationIssues(err.details)
  if (Predicate.isNullish(issues)) {
    return undefined
  }
  return validationToolError(validationMessage(issues), issues.fieldErrors)
}

/**
 * Convert an actionable tool failure to an MCP tool result.
 *
 * @param {unknown} err The failure reported by the tool or Core.
 * @param {ToolErrorContext} [ctx] The tool context used to select a recovery hint.
 * @returns {ToolErrorResult | undefined} The tool result, or undefined when the route should send a JSON-RPC error.
 */
export const toToolError = function toToolError(err: unknown, ctx?: ToolErrorContext): ToolErrorResult | undefined {
  if (err instanceof CorePublicError) {
    return coreToolError(err, ctx)
  }
  if (err instanceof ValidationError) {
    return toValidationToolError(err)
  }
  return isServiceError(err) ? serviceToolError(err, ctx) : undefined
}
