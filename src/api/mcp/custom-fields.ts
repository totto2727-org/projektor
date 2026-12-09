import { Effect, Schema } from 'effect'

import {
  createCustomFieldDef,
  deleteCustomFieldDef,
  listCustomFieldDefs,
  updateCustomFieldDef,
} from '#api/services/custom-fields.ts'
import { EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import { CreateCustomFieldDefSchema, UpdateCustomFieldDefFields } from '#contracts/inputs/custom-fields.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const ListCustomFieldDefsInput = Schema.Struct({
  projectId: Schema.optionalKey(
    Schema.String.annotate({
      description: 'Optional project ID to include project-scoped fields alongside workspace-wide fields',
    }),
  ),
})
const CustomFieldIdInput = Schema.Struct({ id: EntityIdSchema })
const UpdateCustomFieldDefMcpInput = Schema.Struct({
  id: EntityIdSchema,
  ...UpdateCustomFieldDefFields.fields,
})

const decodeListCustomFieldDefs = Schema.decodeUnknownResult(ListCustomFieldDefsInput)
const decodeCustomFieldId = Schema.decodeUnknownResult(CustomFieldIdInput)

export const customFieldsTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List all custom field definitions for the workspace',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { projectId } = yield* decodeEffectWith(decodeListCustomFieldDefs, input)
        return yield* listCustomFieldDefs(ctx, projectId)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(ListCustomFieldDefsInput).schema,
    name: 'list_custom_field_defs',
  },
  {
    annotations: CREATE,
    description: 'Create a new custom field definition (owner/admin only)',
    handler(input, ctx) {
      return createCustomFieldDef(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateCustomFieldDefSchema).schema,
    name: 'create_custom_field_def',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Update a custom field definition label or options (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeCustomFieldId, input)
        const { id: _id, ...fields } = input
        return yield* updateCustomFieldDef(ctx, id, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateCustomFieldDefMcpInput).schema,
    name: 'update_custom_field_def',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a custom field definition (owner/admin only). Fails if any issues have values for this field.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeCustomFieldId, input)
        return yield* deleteCustomFieldDef(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(CustomFieldIdInput).schema,
    name: 'delete_custom_field_def',
  },
]
