import { Effect, Option, Predicate, Result, Schema, SchemaIssue, SchemaTransformation } from 'effect'

import { ValidationError } from '#contracts/errors.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { FieldEntries, FieldsInOrder } from '#contracts/ordered-fields.ts'

export const PathSlugPattern = /^[a-z0-9-]+$/u
export const PATH_SLUG_ERROR = 'Invalid string: must match pattern /^[a-z0-9-]+$/'

const MIN_NON_NEGATIVE_INT = 0
const MIN_POSITIVE_INT = 1

export const structInOrder = function structInOrder<const Entries extends FieldEntries<Schema.Top>>(
  entries: Entries,
): Schema.Struct<FieldsInOrder<Entries>> {
  return Schema.Struct(fieldsInOrder(entries))
}

export const RoleSchema = Schema.Literals(['owner', 'admin', 'member', 'viewer'])
export const StatusSchema = Schema.Literals(['backlog', 'todo', 'in_progress', 'in_review', 'done', 'cancelled'])
export const PrioritySchema = Schema.Literals(['urgent', 'high', 'medium', 'low', 'none'])

/*
 * Identifier guard for single-id mutations (deletes, complete) whose handlers
 * otherwise only cast/typeof-check the id. Co-locates a Schema check with the write
 * so no caller can reach the DB with an empty/non-string id. (PROJ-205)
 */
export const EntityIdSchema = Schema.String.check(Schema.isNonEmpty({ message: 'id is required' }))
export const decodeEntityId = Schema.decodeUnknownResult(EntityIdSchema)
export const UuidSchema = Schema.String.check(Schema.isUUID())
export const EmailSchema = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u, { expected: 'a valid email address' }),
)
export const EMPTY_OBJECT_INPUT_SCHEMA = { type: 'object' } as const

/*
 * Task-type and task-status IDs come in two shapes: runtime-created ones use
 * UUIDs, while seeded defaults use 32-char hex hashes. Accept both (PROJ-69 / PROJ-72).
 */
export const TaxonomyIdEffectSchema = Schema.Union([
  UuidSchema,
  Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/iu, { message: 'Invalid id' })),
])

/*
 * Query-string booleans arrive as strings; MCP sends real JSON booleans.
 * Parse the string forms explicitly so "false" is never treated as truthy.
 */
export const BooleanQuerySchema = Schema.Union([Schema.Boolean, Schema.Literals(['true', '1', 'false', '0', ''])]).pipe(
  Schema.decodeTo(
    Schema.Boolean,
    SchemaTransformation.transform({
      decode: (value) => (Predicate.isBoolean(value) ? value : value === 'true' || value === '1'),
      encode: (value) => value,
    }),
  ),
)

export const NumberQuerySchema = Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(
  Schema.decodeTo(Schema.Finite),
)

export const IntQuerySchema = NumberQuerySchema.check(Schema.isInt())

export const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_NON_NEGATIVE_INT))
export const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_POSITIVE_INT))

export const fieldIssue = function fieldIssue(field: string, message: string): SchemaIssue.Pointer {
  return new SchemaIssue.Pointer([field], new SchemaIssue.InvalidValue({ message }))
}

export const omitUndefinedKeys = function omitUndefinedKeys(input: unknown): unknown {
  if (!Predicate.isObject(input) || globalThis.Array.isArray(input)) {
    return input
  }
  const entries = Object.entries(input)
  if (entries.every(([, value]) => Option.isSome(Option.fromUndefinedOr(value)))) {
    return input
  }
  return Object.fromEntries(entries.filter(([, value]) => Option.isSome(Option.fromUndefinedOr(value))))
}

export type InputDecoder<A> = (input: unknown) => Result.Result<A, Schema.SchemaError>

export const decodeWith = function decodeWith<A>(decoder: InputDecoder<A>, input: unknown): A {
  return Result.getOrThrowWith(decoder(omitUndefinedKeys(input)), ValidationError.fromSchemaError)
}

export const decodeStrictWith = function decodeStrictWith<A>(decoder: InputDecoder<A>, input: unknown): A {
  return Result.getOrThrowWith(decoder(omitUndefinedKeys(input)), ValidationError.fromSchemaError)
}

export const decodeEffectWith = function decodeEffectWith<A>(
  decoder: InputDecoder<A>,
  input: unknown,
): Effect.Effect<A, ValidationError> {
  const decoded = decoder(omitUndefinedKeys(input))
  return Result.isSuccess(decoded)
    ? Effect.succeed(decoded.success)
    : Effect.fail(ValidationError.fromSchemaError(decoded.failure))
}

export const decodeStrictEffectWith = function decodeStrictEffectWith<A>(
  decoder: InputDecoder<A>,
  input: unknown,
): Effect.Effect<A, ValidationError> {
  const decoded = decoder(omitUndefinedKeys(input))
  return Result.isSuccess(decoded)
    ? Effect.succeed(decoded.success)
    : Effect.fail(ValidationError.fromSchemaError(decoded.failure))
}

export const decodeOptionalEffectWith = function decodeOptionalEffectWith<A>(
  decoder: InputDecoder<A>,
  input: unknown,
): Effect.Effect<A, ValidationError> {
  return decodeEffectWith(decoder, Predicate.isNullish(input) ? fieldsInOrder([]) : input)
}
