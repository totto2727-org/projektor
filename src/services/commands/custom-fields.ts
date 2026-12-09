import { Array, Effect, Iterable, Predicate, Schema, String } from 'effect'
import type { SecureRandom } from 'effect/crypto'

import { decodeEffectWith, decodeEntityId } from '#contracts/inputs/common.ts'
import { CreateCustomFieldDefSchema, UpdateCustomFieldDefSchema } from '#contracts/inputs/custom-fields.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { currentEpochSeconds, parseDateMilliseconds } from '#contracts/time.ts'
import { SQL_NULL, buildUpdateSet, d1Commands, runD1Query, sqlNullable } from '#db/reylo.ts'
import type { D1CommandRunner } from '#db/reylo.ts'
import * as fieldQueries from '#services/custom-fields.ts'

import { visibleProjectFilter } from './access.ts'
import { commandUuid } from './command-uuid.ts'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, validationIssues } from './errors.ts'
import countWorkspaceCustomFieldsQuery from './sql/count-workspace-custom-fields.sql'
import deleteCustomFieldDefQuery from './sql/delete-custom-field-def.sql'
import findCustomFieldByProjectKeyQuery from './sql/find-custom-field-by-project-key.sql'
import findCustomFieldByWorkspaceKeyQuery from './sql/find-custom-field-by-workspace-key.sql'
import findCustomFieldDefQuery from './sql/find-custom-field-def.sql'
import findCustomFieldUsageQuery from './sql/find-custom-field-usage.sql'
import insertCustomFieldDefQuery from './sql/insert-custom-field-def.sql'
import listWorkspaceCustomFieldDefsQuery from './sql/list-workspace-custom-field-defs.sql'
import type { ServiceCtx } from './types.ts'

export const listCustomFieldDefs = function listCustomFieldDefs(
  ctx: ServiceCtx,
  projectId?: string,
): ReturnType<typeof fieldQueries.listCustomFieldDefs> {
  return fieldQueries.listCustomFieldDefs(ctx.db, ctx.workspaceId, {
    projectId,
    visibility: visibleProjectFilter(ctx, 'custom_field_definitions.project_id'),
  })
}

type CustomFieldOptions = (typeof CreateCustomFieldDefSchema.Type)['options']

const decodeCreateCustomFieldDef = Schema.decodeUnknownResult(CreateCustomFieldDefSchema)
const decodeUpdateCustomFieldDef = Schema.decodeUnknownResult(UpdateCustomFieldDefSchema)

const assertOptionsAllowedForType = function assertOptionsAllowedForType(
  type: string,
  options: CustomFieldOptions,
): Effect.Effect<void, ValidationError> {
  if (type !== 'select' && options && Array.isReadonlyArrayNonEmpty(options)) {
    return Effect.fail(new ValidationError(validationIssues(['options can only be set for select fields'])))
  }
  return Effect.void
}

const assertCustomFieldKeyAvailable = Effect.fn('assertCustomFieldKeyAvailable')(function* (
  commands: D1CommandRunner,
  workspaceId: string,
  { projectId, key }: Pick<typeof CreateCustomFieldDefSchema.Type, 'projectId' | 'key'>,
): Effect.fn.Return<void, ConflictError> {
  const existing =
    Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)
      ? yield* commands.run(findCustomFieldByProjectKeyQuery, { key, projectId, workspaceId })
      : yield* commands.run(findCustomFieldByWorkspaceKeyQuery, { key, workspaceId })
  if (existing) {
    yield* Effect.fail(new ConflictError(`Custom field key '${key}' already exists`))
  }
})

const MAX_WORKSPACE_FIELD_DEFINITIONS = 50

const assertCustomFieldDefLimitNotReached = Effect.fn('assertCustomFieldDefLimitNotReached')(function* (
  commands: D1CommandRunner,
  workspaceId: string,
): Effect.fn.Return<void, ValidationError> {
  const { count } = yield* commands.run(countWorkspaceCustomFieldsQuery, { workspaceId })
  if (count >= MAX_WORKSPACE_FIELD_DEFINITIONS) {
    yield* Effect.fail(
      new ValidationError(
        validationIssues([`Maximum of ${MAX_WORKSPACE_FIELD_DEFINITIONS} custom field definitions per workspace`]),
      ),
    )
  }
})

interface CreatedCustomField {
  id: string
  key: string
  label: string
  type: (typeof CreateCustomFieldDefSchema.Type)['type']
}

const serializeFieldOptions = function serializeFieldOptions(options: CustomFieldOptions): string | undefined {
  return options && Array.isReadonlyArrayNonEmpty(options) ? JSON.stringify(options) : undefined
}

export const createCustomFieldDef = Effect.fn('createCustomFieldDef')(function* (
  ctx: ServiceCtx,
  raw: unknown,
): Effect.fn.Return<CreatedCustomField, unknown, SecureRandom.SecureRandom> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const data = yield* decodeEffectWith(decodeCreateCustomFieldDef, raw)
  const { key, label, type, options, projectId } = data

  yield* assertOptionsAllowedForType(type, options)

  const commands = d1Commands(ctx.db)
  yield* assertCustomFieldKeyAvailable(commands, ctx.workspaceId, data)
  yield* assertCustomFieldDefLimitNotReached(commands, ctx.workspaceId)

  const id = yield* commandUuid
  const now = currentEpochSeconds()
  yield* commands.run(insertCustomFieldDefQuery, {
    createdAt: now,
    id,
    key,
    label,
    options: sqlNullable(serializeFieldOptions(options)),
    projectId: sqlNullable(projectId),
    type,
    workspaceId: ctx.workspaceId,
  })

  return { id, key, label, type }
}, Effect.uninterruptible)

export const updateCustomFieldDef = Effect.fn('updateCustomFieldDef')(function* (
  ctx: ServiceCtx,
  id: string,
  raw: unknown,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }
  const data = yield* decodeEffectWith(decodeUpdateCustomFieldDef, raw)

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findCustomFieldDefQuery, { id, workspaceId: ctx.workspaceId })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Custom field not found'))
  }
  yield* assertOptionsAllowedForType(existing.type, data.options)

  const setClause = buildUpdateSet([
    ['label', data.label],
    ['options', data.options ? (serializeFieldOptions(data.options) ?? SQL_NULL) : undefined],
  ])
  if (setClause) {
    yield* commands.runDynamic({
      params: [...setClause.params, id, ctx.workspaceId],
      sql: `UPDATE custom_field_definitions SET ${setClause.sql} WHERE id = ? AND workspace_id = ?`,
    })
  }

  return { ok: true }
}, Effect.uninterruptible)

export const deleteCustomFieldDef = Effect.fn('deleteCustomFieldDef')(function* (
  ctx: ServiceCtx,
  id: string,
): Effect.fn.Return<{ ok: boolean }, unknown> {
  yield* decodeEffectWith(decodeEntityId, id)
  if (ctx.role === 'member' || ctx.role === 'viewer') {
    return yield* Effect.fail(new ForbiddenError())
  }

  const commands = d1Commands(ctx.db)
  const existing = yield* commands.run(findCustomFieldDefQuery, { id, workspaceId: ctx.workspaceId })
  if (!existing) {
    return yield* Effect.fail(new NotFoundError('Custom field not found'))
  }

  const inUse = yield* commands.run(findCustomFieldUsageQuery, { fieldId: id })
  if (inUse) {
    return yield* Effect.fail(new ConflictError('Custom field is in use by one or more issues'))
  }

  yield* commands.run(deleteCustomFieldDefQuery, { id, workspaceId: ctx.workspaceId })

  return { ok: true }
}, Effect.uninterruptible)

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
  yield* d1Commands(db).batch(statements)
})

interface StoredCustomFieldDef {
  id: string
  key: string
  type: string
  options: string | null
}

const assertValidCustomFieldValue = function assertValidCustomFieldValue(
  key: string,
  value: string,
  def: StoredCustomFieldDef,
): void {
  if (def.type === 'number') {
    // oxlint-disable-next-line unicorn/prefer-number-coercion -- Numeric custom fields accept a finite decimal prefix followed by text.
    if (!Number.isFinite(Number.parseFloat(value))) {
      throw new ValidationError(validationIssues([], { [key]: [`Custom field '${key}' expects a number`] }))
    }
  } else if (def.type === 'select') {
    const options: unknown = isNonEmptyText(def.options) ? JSON.parse(def.options) : []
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

  const defs = await runD1Query(db, listWorkspaceCustomFieldDefsQuery, { workspaceId })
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

    const value = globalThis.String(rawValue)
    assertValidCustomFieldValue(key, value, def)

    writes.push({ fieldId: def.id, value })
  })

  return writes
}

// 3 cols/row x 30 rows = 90 params (< 100 D1 bind cap).
const CUSTOM_FIELD_UPSERT_CHUNK_SIZE = 30

export const buildCustomFieldUpsertStatements = function buildCustomFieldUpsertStatements(
  db: D1Database,
  issueId: string,
  writes: { fieldId: string; value: string }[],
): D1PreparedStatement[] {
  if (Array.isReadonlyArrayEmpty(writes)) {
    return []
  }
  const batchCount = Math.ceil(writes.length / CUSTOM_FIELD_UPSERT_CHUNK_SIZE)
  return Array.makeBy(batchCount, (batchIndex): D1PreparedStatement => {
    const offset = batchIndex * CUSTOM_FIELD_UPSERT_CHUNK_SIZE
    const rowChunk = writes.slice(offset, offset + CUSTOM_FIELD_UPSERT_CHUNK_SIZE)
    const placeholders = rowChunk.map(() => '(?, ?, ?)').join(', ')
    const params = rowChunk.flatMap(({ fieldId, value }) => [issueId, fieldId, value])
    return db
      .prepare(
        `INSERT INTO custom_field_values (issue_id, field_id, value) VALUES ${placeholders} ON CONFLICT (issue_id, field_id) DO UPDATE SET value = excluded.value`,
      )
      .bind(...params)
  })
}
