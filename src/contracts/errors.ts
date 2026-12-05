// oxlint-disable-next-line eslint/max-classes-per-file -- Domain dispatch uses the distinct constructors in this shared error hierarchy.
import { Array, Data, Option, Predicate, Redacted } from 'effect'

import { HTTP_BAD_GATEWAY } from '#contracts/http-status.ts'
import type { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'

export interface ZodFlattenOutput {
  formErrors: string[]
  fieldErrors?: Record<string, string[]>
}

interface ZodFlattenInput {
  formErrors: string[]
  fieldErrors?: Record<string, string[] | undefined>
}

export const validationIssues = function validationIssues(
  formErrors: ZodFlattenInput['formErrors'],
  fieldErrors?: ZodFlattenInput['fieldErrors'],
): ZodFlattenOutput {
  if (Predicate.isNullish(fieldErrors)) {
    return { formErrors }
  }
  const fields = Object.entries(fieldErrors).flatMap(([field, messages]) =>
    Predicate.isNotNullish(messages) && Array.isArrayNonEmpty(messages) ? [[field, messages] as const] : [],
  )
  return Array.isArrayNonEmpty(fields) ? { formErrors, fieldErrors: Object.fromEntries(fields) } : { formErrors }
}

// oxlint-disable-next-line rules/require-tagged-error, unicorn/custom-error-definition -- HTTP and MCP dispatch on this superclass and its subclasses; native Error keeps the inherited name and non-enumerable message.
export abstract class ServiceError extends Error {
  public abstract get kind(): string
}

export class ValidationError extends ServiceError {
  // oxlint-disable-next-line rules/no-readonly -- HTTP and MCP validation adapters consume the same enumerable issues payload.
  public readonly issues: ZodFlattenOutput
  public kind = 'validation' as const
  // oxlint-disable-next-line unicorn/custom-error-definition -- Preserve the inherited Error name used by public stringification and stack headers.
  public constructor(issues: ZodFlattenInput) {
    super('Validation failed')
    this.issues = validationIssues(issues.formErrors, issues.fieldErrors)
  }
}

export class NotFoundError extends ServiceError {
  // oxlint-disable-next-line rules/no-readonly -- HTTP 404 responses spread these details; keep the error's own enumerable details binding readonly.
  public readonly details?: Record<string, unknown>
  public kind = 'not_found' as const
  // oxlint-disable-next-line unicorn/custom-error-definition -- Preserve the inherited Error name used by public stringification and stack headers.
  public constructor(message = 'Not found', details?: Record<string, unknown>) {
    super(message)
    this.details = details
  }
}

export class ForbiddenError extends ServiceError {
  public kind = 'forbidden' as const
  // oxlint-disable-next-line unicorn/custom-error-definition -- Preserve the inherited Error name used by public stringification and stack headers.
  public constructor(message = 'Forbidden') {
    super(message)
  }
}

export class ConflictError extends ServiceError {
  // oxlint-disable-next-line rules/no-readonly -- MCP conflict hints read revision details from this error; keep its own enumerable details binding readonly.
  public readonly details?: Record<string, unknown>
  public kind = 'conflict' as const
  // oxlint-disable-next-line unicorn/custom-error-definition -- Preserve the inherited Error name used by public stringification and stack headers.
  public constructor(message = 'Conflict', details?: Record<string, unknown>) {
    super(message)
    this.details = details
  }
}

export class PayloadTooLargeError extends ServiceError {
  public kind = 'payload_too_large' as const
  // oxlint-disable-next-line unicorn/custom-error-definition -- Preserve the inherited Error name used by public stringification and stack headers.
  public constructor(message = 'Payload too large') {
    super(message)
  }
}

export class UnsupportedMediaTypeError extends ServiceError {
  public kind = 'unsupported_media_type' as const
  // oxlint-disable-next-line unicorn/custom-error-definition -- Preserve the inherited Error name used by public stringification and stack headers.
  public constructor(message = 'Unsupported media type') {
    super(message)
  }
}

export type ApiFailureKind = 'configuration' | 'request' | 'network' | 'http' | 'redirect' | 'json' | 'schema'

/** Display only message/status. Diagnostic causes stay structured and redacted. */
export class ApiError extends Data.TaggedError('ApiError')<
  Readonly<{
    kind: ApiFailureKind
    status: number
    message: string
    cause?: Redacted.Redacted<unknown>
    details?: Readonly<Record<string, unknown>>
  }>
> {
  public constructor({
    kind,
    status,
    message,
    cause,
    details,
  }: {
    kind: ApiFailureKind
    status: number
    message: string
    cause?: unknown
    details?: Readonly<Record<string, unknown>>
  }) {
    const suppliedCause = Option.fromUndefinedOr(cause)
    super({
      kind,
      status,
      message,
      ...(Option.isSome(suppliedCause) ? { cause: Redacted.make(suppliedCause.value) } : undefined),
      ...(Predicate.isNullish(details) ? undefined : { details }),
    })
  }
}

export class ScopeError extends Data.TaggedError('ScopeError')<
  Readonly<{
    status: typeof HTTP_BAD_REQUEST | typeof HTTP_FORBIDDEN | typeof HTTP_NOT_FOUND
    message: string
  }>
> {
  public constructor(status: typeof HTTP_BAD_REQUEST | typeof HTTP_FORBIDDEN | typeof HTTP_NOT_FOUND, message: string) {
    super({ status, message })
  }
}

/**
 * Map diagnostics from the operation's own concrete response decoder.
 *
 * @param {unknown} cause The error raised while reading or validating the response.
 * @returns {ApiError} The existing API error or a schema error that presents a generic response message.
 */
export const responseError = function responseError(cause: unknown): ApiError {
  if (cause instanceof ApiError) {
    return cause
  }
  return new ApiError({
    kind: 'schema',
    status: HTTP_BAD_GATEWAY,
    message: 'The API returned an unexpected response.',
    cause,
  })
}
