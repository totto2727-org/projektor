import { Effect, Option, Predicate, Result, Schema, SchemaIssue, SchemaTransformation } from 'effect'
import { z } from 'zod'

import { ValidationError } from '#contracts/errors.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import type { FieldEntries, FieldsInOrder } from '#contracts/ordered-fields.ts'

export const objectInOrder = function objectInOrder<const Entries extends FieldEntries<z.ZodType>>(
  entries: Entries,
): ReturnType<typeof z.object<FieldsInOrder<Entries>>> {
  return z.object(fieldsInOrder(entries))
}

export const PathSlugPattern = /^[a-z0-9-]+$/u
export const PATH_SLUG_ERROR = 'Invalid string: must match pattern /^[a-z0-9-]+$/'

export const RoleEnum = z.enum(['owner', 'admin', 'member', 'viewer'])

export const StatusEnum = z.enum(['backlog', 'todo', 'in_progress', 'in_review', 'done', 'cancelled'])
export const PriorityEnum = z.enum(['urgent', 'high', 'medium', 'low', 'none'])

/*
 * Identifier guard for single-id mutations (deletes, complete) whose handlers
 * otherwise only cast/typeof-check the id. Co-locates a Zod check with the write
 * so no caller can reach the DB with an empty/non-string id. (PROJ-205)
 */
export const IdSchema = z.string().nonempty('id is required')

/*
 * Task-type and task-status IDs come in two shapes: runtime-created ones use
 * crypto.randomUUID() (dashed UUID), while seeded defaults use 32-char hex
 * hashes (e.g. "ea3df70345804c3d26ebf139816cae8f"). Accept both so the seeded
 * Epic type / default statuses can actually be assigned to issues. See PROJ-69.
 *
 * PROJ-72 decision: keep the dual format (this schema) rather than migrating
 * seeded rows to real UUIDs. Normalizing would require rewriting seeded IDs
 * and every FK referencing them (issues.type_id/status_id) for a cosmetic
 * win; codifying the convention is cheap and the audited call sites
 * (issues.ts typeId/statusId) already use it correctly. Any *single-id*
 * field that can hold a task-type or task-status ID must use
 * TaxonomyIdSchema, never `.uuid()` directly. Deliberate exceptions:
 * comma-separated filter params (issues.ts statusIds/excludeTypeIds) stay
 * plain z.string() since they're split and passed straight to inArray() /
 * notInArray(), not validated as a single id shape.
 */
export const TaxonomyIdSchema = z.union([z.uuid(), z.string().regex(/^[0-9a-f]{32}$/iu, 'Invalid id')])

/*
 * Query-string booleans arrive as strings; MCP sends real JSON booleans. z.coerce.boolean()
 * makes the string "false" truthy (any non-empty string coerces to true), silently inverting
 * params like needsAudit=false. Parse the string forms explicitly instead. "" (bare ?flag with
 * no value) maps to false, matching Boolean("") under the old z.coerce.boolean() behavior.
 */
export const BooleanQueryParam = z.union([
  z.boolean(),
  z.enum(['true', '1']).transform(() => true),
  z.enum(['false', '0', '']).transform(() => false),
])

// --- Effect Schema shared primitives ---

export const structInOrder = function structInOrder<const Entries extends FieldEntries<Schema.Top>>(
  entries: Entries,
): Schema.Struct<FieldsInOrder<Entries>> {
  return Schema.Struct(fieldsInOrder(entries))
}

export const RoleSchema = Schema.Literals(['owner', 'admin', 'member', 'viewer'])
export const StatusSchema = Schema.Literals(['backlog', 'todo', 'in_progress', 'in_review', 'done', 'cancelled'])
export const PrioritySchema = Schema.Literals(['urgent', 'high', 'medium', 'low', 'none'])

export const EntityIdSchema = Schema.String.check(Schema.isNonEmpty({ message: 'id is required' }))
export const decodeEntityId = Schema.decodeUnknownResult(EntityIdSchema)
export const UuidSchema = Schema.String.check(Schema.isUUID())
export const EmailSchema = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u, { expected: 'a valid email address' }),
)
export const EMPTY_OBJECT_INPUT_SCHEMA = { type: 'object' } as const

export const TaxonomyIdEffectSchema = Schema.Union([
  UuidSchema,
  Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/iu, { message: 'Invalid id' })),
])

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

const MIN_NON_NEGATIVE_INT = 0
const MIN_POSITIVE_INT = 1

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
