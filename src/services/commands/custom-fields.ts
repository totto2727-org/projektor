import { and, eq, isNull, sql } from 'drizzle-orm'
import { Iterable, Array, Predicate, Effect, String, Option } from 'effect'
import type { SecureRandom } from 'effect/crypto'
import { flattenError } from 'zod'

import { IdSchema } from '#contracts/inputs/common.ts'
import { CreateCustomFieldDefSchema, UpdateCustomFieldDefSchema } from '#contracts/inputs/custom-fields.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'
import { currentEpochSeconds, parseDateMilliseconds } from '#contracts/time.ts'
import { drizzle, schema } from '#db'
import * as fieldQueries from '#services/custom-fields.ts'

import { visibleProjectFilter } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import type { ServiceCtx } from './types.ts'

export interface CustomFieldDef {
  id: string
  workspace_id: string
  project_id: string | null
  key: string
  label: string
  type: string
  options: string | null
  created_at: number
}

export interface CustomFieldValue {
  key: string
  label: string
  type: string
  value: string
}

export const listCustomFieldDefs = async function listCustomFieldDefs(
  ctx: ServiceCtx,
  projectId?: string | null,
): Promise<Effect.Success<ReturnType<typeof fieldQueries.listCustomFieldDefs>>> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The custom-field command returns the project-filtered definitions to its Promise caller.
  return Effect.runPromise(
    fieldQueries.listCustomFieldDefs(ctx.db, ctx.workspaceId, {
      projectId,
      visibility: visibleProjectFilter(ctx, schema.customFieldDefinitions.projectId),
    }),
  )
}

const assertOptionsAllowedForType = function assertOptionsAllowedForType(
  type: string,
  options: string[] | undefined,
): void {
  if (type !== 'select' && options && Array.isArrayNonEmpty(options)) {
    throw new ValidationError(validationIssues(['options can only be set for select fields'], {}))
  }
}

const assertCustomFieldKeyAvailable = async function assertCustomFieldKeyAvailable(
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
  { projectId, key }: Pick<ReturnType<typeof CreateCustomFieldDefSchema.parse>, 'projectId' | 'key'>,
): Promise<void> {
  const projCondition =
    Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)
      ? eq(schema.customFieldDefinitions.projectId, projectId)
      : isNull(schema.customFieldDefinitions.projectId)

  const existing = await orm
    .select({ id: schema.customFieldDefinitions.id })
    .from(schema.customFieldDefinitions)
    .where(
      and(
        eq(schema.customFieldDefinitions.workspaceId, workspaceId),
        projCondition,
        eq(schema.customFieldDefinitions.key, key),
      ),
    )
    .get()
  if (existing) {
    throw new ConflictError(`Custom field key '${key}' already exists`)
  }
}

const MAX_WORKSPACE_FIELD_DEFINITIONS = 50

const assertCustomFieldDefLimitNotReached = async function assertCustomFieldDefLimitNotReached(
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
): Promise<void> {
  const count = await orm.$count(
    schema.customFieldDefinitions,
    eq(schema.customFieldDefinitions.workspaceId, workspaceId),
  )
  if (count >= MAX_WORKSPACE_FIELD_DEFINITIONS) {
    throw new ValidationError(
      validationIssues([`Maximum of ${MAX_WORKSPACE_FIELD_DEFINITIONS} custom field definitions per workspace`], {}),
    )
  }
}

interface CreatedCustomField {
  id: string
  key: string
  label: string
  type: ReturnType<typeof CreateCustomFieldDefSchema.parse>['type']
}

const serializeFieldOptions = function serializeFieldOptions(options: string[] | null | undefined): string | undefined {
  return options && Array.isArrayNonEmpty(options) ? JSON.stringify(options) : undefined
}

export const createCustomFieldDef = Effect.fn('createCustomFieldDef')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<CreatedCustomField, unknown, SecureRandom.SecureRandom> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }
  const result = CreateCustomFieldDefSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { key, label, type, options, projectId } = result.data

  assertOptionsAllowedForType(type, options)

  const orm = drizzle(ctx.db, { schema })
  yield* Effect.promise(async () => assertCustomFieldKeyAvailable(orm, ctx.workspaceId, result.data))
  yield* Effect.promise(async () => assertCustomFieldDefLimitNotReached(orm, ctx.workspaceId))

  const id = yield* commandUuid
  const now = currentEpochSeconds()
  yield* Effect.promise(async () =>
    orm.insert(schema.customFieldDefinitions).values(
      fieldsInOrder([
        ['id', id],
        ['workspaceId', ctx.workspaceId],
        ['projectId', projectId],
        ['key', key],
        ['label', label],
        ['type', type],
        ['options', serializeFieldOptions(options)],
        ['createdAt', now],
      ]),
    ),
  )

  return { id, key, label, type }
}, Effect.uninterruptible)

const getCustomFieldDefForUpdate = async function getCustomFieldDefForUpdate(
  orm: ReturnType<typeof drizzle>,
  workspaceId: string,
  id: string,
): Promise<{ id: string; type: 'number' | 'user' | 'text' | 'select' | 'date' }> {
  const existing = await orm
    .select({ id: schema.customFieldDefinitions.id, type: schema.customFieldDefinitions.type })
    .from(schema.customFieldDefinitions)
    .where(and(eq(schema.customFieldDefinitions.id, id), eq(schema.customFieldDefinitions.workspaceId, workspaceId)))
    .get()
  if (!existing) {
    throw new NotFoundError('Custom field not found')
  }
  return existing
}

const buildCustomFieldUpdateSet = function buildCustomFieldUpdateSet(
  data: ReturnType<typeof UpdateCustomFieldDefSchema.parse>,
  existingType: string,
): Record<string, unknown> {
  if ('options' in data && Option.isSome(Option.fromUndefinedOr(data.options)) && existingType !== 'select') {
    throw new ValidationError(validationIssues(['options can only be set for select fields'], {}))
  }

  const setObj: Record<string, unknown> = {}
  if (Predicate.isNotNullish(data.label)) {
    setObj.label = data.label
  }
  if ('options' in data) {
    // oxlint-disable-next-line unicorn/no-null -- An empty options update must clear previously stored choices.
    setObj.options = serializeFieldOptions(data.options) ?? null
  }

  if (Array.isArrayEmpty(Object.keys(setObj))) {
    throw new ValidationError(validationIssues(['Nothing to update'], {}))
  }

  return setObj
}

export const updateCustomFieldDef = async function updateCustomFieldDef(
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Promise<{ ok: boolean }> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }
  const result = UpdateCustomFieldDefSchema.safeParse(raw)
  if (!result.success) {
    throw new ValidationError(flattenError(result.error))
  }
  const { data } = result

  const orm = drizzle(ctx.db, { schema })
  const existing = await getCustomFieldDefForUpdate(orm, ctx.workspaceId, id)
  const setObj = buildCustomFieldUpdateSet(data, existing.type)

  await orm
    .update(schema.customFieldDefinitions)
    .set(setObj)
    .where(
      and(eq(schema.customFieldDefinitions.id, id), eq(schema.customFieldDefinitions.workspaceId, ctx.workspaceId)),
    )

  return { ok: true }
}

export const deleteCustomFieldDef = async function deleteCustomFieldDef(
  ctx: ServiceCtx,
  id: string,
): Promise<{ ok: boolean }> {
  const idCheck = IdSchema.safeParse(id)
  if (!idCheck.success) {
    throw new ValidationError(validationIssues(flattenError(idCheck.error).formErrors, {}))
  }
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    throw new ForbiddenError()
  }

  const orm = drizzle(ctx.db, { schema })
  const existing = await orm
    .select({ id: schema.customFieldDefinitions.id })
    .from(schema.customFieldDefinitions)
    .where(
      and(eq(schema.customFieldDefinitions.id, id), eq(schema.customFieldDefinitions.workspaceId, ctx.workspaceId)),
    )
    .get()
  if (!existing) {
    throw new NotFoundError('Custom field not found')
  }

  const inUse = await orm
    .select({ issueId: schema.customFieldValues.issueId })
    .from(schema.customFieldValues)
    .where(eq(schema.customFieldValues.fieldId, id))
    .get()
  if (inUse) {
    throw new ConflictError('Custom field is in use by one or more issues')
  }

  await orm
    .delete(schema.customFieldDefinitions)
    .where(
      and(eq(schema.customFieldDefinitions.id, id), eq(schema.customFieldDefinitions.workspaceId, ctx.workspaceId)),
    )

  return { ok: true }
}

export const buildDefaultCustomFieldStatements = Effect.fn('buildDefaultCustomFieldStatements')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<D1PreparedStatement[], unknown, SecureRandom.SecureRandom> {
  return [
    db
      .prepare(`INSERT INTO custom_field_definitions
    (id,workspace_id,project_id,key,label,type,options,created_at)
    SELECT ?, ?, NULL, 'story_points', 'Story Points', 'number', NULL, ?
    WHERE NOT EXISTS (SELECT 1 FROM custom_field_definitions
      WHERE workspace_id = ? AND project_id IS NULL AND key = 'story_points')`)
      .bind(yield* commandUuid, workspaceId, currentEpochSeconds(), workspaceId),
  ]
})

export const seedDefaultCustomFields = Effect.fn('seedDefaultCustomFields')(function* (
  db: D1Database,
  workspaceId: string,
): Effect.fn.Return<void, unknown, SecureRandom.SecureRandom> {
  const statements = yield* buildDefaultCustomFieldStatements(db, workspaceId)
  yield* Effect.promise(async () => db.batch(statements))
})

const assertValidCustomFieldValue = function assertValidCustomFieldValue(
  key: string,
  value: string,
  def: typeof schema.customFieldDefinitions.$inferSelect,
): void {
  if (def.type === 'number') {
    // oxlint-disable-next-line unicorn/prefer-number-coercion -- Numeric custom fields accept a finite decimal prefix followed by text.
    if (!Number.isFinite(Number.parseFloat(value))) {
      throw new ValidationError(validationIssues([], { [key]: [`Custom field '${key}' expects a number`] }))
    }
  } else if (def.type === 'select') {
    const options: unknown = isNonEmptyText(def.options) ? JSON.parse(def.options) : []
    // Historical select options include strings and mixed arrays. Both support the original includes(value) operation.
    if (!Predicate.isString(options) && !globalThis.Array.isArray(options)) {
      // oxlint-disable-next-line rules/require-tagged-error -- Invalid stored JSON shapes failed with a native TypeError before validation and still signal a storage error.
      throw new TypeError('Stored select options do not support includes')
    }
    if (!options.includes(value)) {
      throw new ValidationError(
        validationIssues([], { [key]: [`Value '${value}' is not a valid option for field '${key}'`] }),
      )
    }
  } else if (def.type === 'date' && Number.isNaN(parseDateMilliseconds(value))) {
    throw new ValidationError(validationIssues([], { [key]: [`Custom field '${key}' expects a valid date`] }))
  }
}

export const validateCustomFields = async function validateCustomFields(
  db: D1Database,
  workspaceId: string,
  customFields: Record<string, unknown>,
): Promise<{ fieldId: string; value: string }[]> {
  if (Array.isArrayEmpty(Object.keys(customFields))) {
    return []
  }

  const orm = drizzle(db, { schema })
  const defs = await orm
    .select()
    .from(schema.customFieldDefinitions)
    .where(eq(schema.customFieldDefinitions.workspaceId, workspaceId))

  const defsByKey = new Map(defs.map((definition) => [definition.key, definition]))
  const writes: { fieldId: string; value: string }[] = []

  Iterable.forEach(Object.entries(customFields), ([key, rawValue]) => {
    const def = defsByKey.get(key)
    if (!def) {
      throw new ValidationError(validationIssues([], { [key]: [`Unknown custom field key: ${key}`] }))
    }

    if (Predicate.isNullish(rawValue) || (Predicate.isString(rawValue) && String.isEmpty(rawValue))) {
      return
    }

    // Custom fields accept values that can be converted to strings, including objects.
    const value = globalThis.String(rawValue)
    assertValidCustomFieldValue(key, value, def)

    writes.push({ fieldId: def.id, value })
  })

  return writes
}

/*
 * PROJ-870: replaces writeCustomFieldValues' one-upsert-per-field loop. Builds (without
 * executing) multi-row upserts for every custom-field write on one issue, so the caller can
 * fold them into its own ctx.db.batch() alongside the issue write. Chunked for D1's
 * 100-bound-param cap: 3 params/row x 30 rows = 90, same headroom as services/sql.ts.
 */
// 3 cols/row
const CUSTOM_FIELD_UPSERT_CHUNK_SIZE = 30

export const buildCustomFieldUpsertStatements = function buildCustomFieldUpsertStatements(
  db: D1Database,
  issueId: string,
  writes: Readonly<{ fieldId: string; value: string }[]>,
): D1PreparedStatement[] {
  if (Array.isReadonlyArrayEmpty(writes)) {
    return []
  }
  const orm = drizzle(db, { schema })
  const batchCount = Math.ceil(writes.length / CUSTOM_FIELD_UPSERT_CHUNK_SIZE)
  return Array.makeBy(batchCount, (batchIndex): D1PreparedStatement => {
    const offset = batchIndex * CUSTOM_FIELD_UPSERT_CHUNK_SIZE
    const rowChunk = writes
      .slice(offset, offset + CUSTOM_FIELD_UPSERT_CHUNK_SIZE)
      .map(({ fieldId, value }) => ({ issueId, fieldId, value }))
    const query = orm
      .insert(schema.customFieldValues)
      .values(rowChunk)
      .onConflictDoUpdate({
        target: [schema.customFieldValues.issueId, schema.customFieldValues.fieldId],
        set: { value: sql`excluded.value` },
      })
      .toSQL()
    return db.prepare(query.sql).bind(...query.params)
  })
}

export const batchLoadCustomFields = async function batchLoadCustomFields(
  db: D1Database,
  workspaceId: string,
  issueIds: string[],
): Promise<Record<string, CustomFieldValue[]>> {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- The Promise batch API exposes workspace-scoped field values for the supplied issue IDs.
  return Effect.runPromise(fieldQueries.batchLoadCustomFields(db, workspaceId, issueIds))
}
