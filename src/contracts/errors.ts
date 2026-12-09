// oxlint-disable-next-line eslint/max-classes-per-file -- Domain dispatch uses the distinct constructors in this shared error hierarchy.
import { Array, Data, Iterable, Option, Predicate, Redacted, SchemaIssue } from 'effect'
import type { Schema } from 'effect'

import { HTTP_BAD_GATEWAY } from '#contracts/http-status.ts'
import type { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'

export interface ValidationIssuesOutput {
  formErrors: string[]
  fieldErrors?: Record<string, string[]>
}

interface ValidationIssuesInput {
  formErrors: string[]
  fieldErrors?: Record<string, string[] | undefined>
}

export const validationIssues = function validationIssues(
  formErrors: ValidationIssuesInput['formErrors'],
  fieldErrors?: ValidationIssuesInput['fieldErrors'],
): ValidationIssuesOutput {
  if (Predicate.isNullish(fieldErrors)) {
    return { formErrors }
  }
  const fields = Object.entries(fieldErrors).flatMap(([field, messages]) =>
    Predicate.isNotNullish(messages) && Array.isArrayNonEmpty(messages) ? [[field, messages] as const] : [],
  )
  return Array.isArrayNonEmpty(fields) ? { formErrors, fieldErrors: Object.fromEntries(fields) } : { formErrors }
}

const formatSchemaIssues = SchemaIssue.makeFormatterStandardSchemaV1()

export class ValidationError extends Data.TaggedError('ValidationError')<{
  message: string
  issues: ValidationIssuesOutput
}> {
  public kind = 'validation' as const

  public static fromSchemaError = (error: Schema.SchemaError): ValidationError => {
    const formErrors: string[] = []
    const fieldErrors = new Map<string, string[]>()
    Iterable.forEach(formatSchemaIssues(error.issue).issues, ({ path, message }) => {
      const segment = path?.[0]
      const key = Predicate.isObject(segment) ? segment.key : segment
      if (Predicate.isString(key)) {
        const previous = fieldErrors.get(key) ?? []
        previous.push(message)
        fieldErrors.set(key, previous)
      } else {
        formErrors.push(message)
      }
    })
    return new ValidationError({ formErrors, fieldErrors: Object.fromEntries(fieldErrors) })
  }

  public constructor(issues: ValidationIssuesInput) {
    super({ message: 'Validation failed', issues: validationIssues(issues.formErrors, issues.fieldErrors) })
  }
}

type DetailedErrorPayload = Readonly<{ message: string; details?: Record<string, unknown> }>

export class NotFoundError extends Data.TaggedError('NotFoundError')<DetailedErrorPayload> {
  public kind = 'not_found' as const

  public constructor(message = 'Not found', details?: Record<string, unknown>) {
    super({ message, ...(Predicate.isNotNullish(details) ? { details } : undefined) })
  }
}

export class ForbiddenError extends Data.TaggedError('ForbiddenError')<{ message: string }> {
  public kind = 'forbidden' as const

  public constructor(message = 'Forbidden') {
    super({ message })
  }
}

export class ConflictError extends Data.TaggedError('ConflictError')<DetailedErrorPayload> {
  public kind = 'conflict' as const

  public constructor(message = 'Conflict', details?: Record<string, unknown>) {
    super({ message, ...(Predicate.isNotNullish(details) ? { details } : undefined) })
  }
}

export class PayloadTooLargeError extends Data.TaggedError('PayloadTooLargeError')<{ message: string }> {
  public kind = 'payload_too_large' as const

  public constructor(message = 'Payload too large') {
    super({ message })
  }
}

export class UnsupportedMediaTypeError extends Data.TaggedError('UnsupportedMediaTypeError')<{ message: string }> {
  public kind = 'unsupported_media_type' as const

  public constructor(message = 'Unsupported media type') {
    super({ message })
  }
}

export type ServiceError =
  | ValidationError
  | NotFoundError
  | ForbiddenError
  | ConflictError
  | PayloadTooLargeError
  | UnsupportedMediaTypeError

export const isServiceError: Predicate.Refinement<unknown, ServiceError> = (error) =>
  error instanceof ValidationError ||
  error instanceof NotFoundError ||
  error instanceof ForbiddenError ||
  error instanceof ConflictError ||
  error instanceof PayloadTooLargeError ||
  error instanceof UnsupportedMediaTypeError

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
