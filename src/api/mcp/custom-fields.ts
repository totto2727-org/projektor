import { Effect, String, Predicate } from 'effect'

import {
  createCustomFieldDef,
  deleteCustomFieldDef,
  listCustomFieldDefs,
  updateCustomFieldDef,
} from '#api/services/custom-fields.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, READ } from './annotations.ts'
import {
  objectInputSchema,
  requiredObjectInputSchema,
  describedInputProperty,
  optionalStringArgument,
} from './input-schema.ts'
import type { MCPTool } from './types.ts'

export const customFieldsTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List all custom field definitions for the workspace',
    handler(input, ctx) {
      return listCustomFieldDefs(ctx, optionalStringArgument(input.projectId, 'projectId'))
    },
    inputSchema: objectInputSchema({
      projectId: describedInputProperty(
        'string',
        'Optional project ID to include project-scoped fields alongside workspace-wide fields',
      ),
    }),
    name: 'list_custom_field_defs',
  },
  {
    annotations: CREATE,
    description: 'Create a new custom field definition (owner/admin only)',
    handler(input, ctx) {
      return createCustomFieldDef(ctx, input)
    },
    inputSchema: requiredObjectInputSchema(['key', 'label', 'type'], {
      key: describedInputProperty('string', 'Unique key (lowercase letters, digits, underscores)'),
      label: describedInputProperty('string', 'Human-readable label'),
      type: { type: 'string', enum: ['text', 'number', 'select', 'date', 'user'], description: 'Field type' },
      options: { type: 'array', items: { type: 'string' }, description: 'Allowed choices for a select field' },
      projectId: describedInputProperty('string', 'Scope to a project. Omit for a workspace-wide field.'),
    }),
    name: 'create_custom_field_def',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Update a custom field definition label or options (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id, ...fields } = input
        if (!Predicate.isString(id) || String.isEmpty(id)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['id is required'])))
        }
        return yield* updateCustomFieldDef(ctx, id, fields)
      })
    },
    inputSchema: requiredObjectInputSchema(['id'], {
      id: { type: 'string' },
      label: { type: 'string' },
      options: {
        type: 'array',
        items: { type: 'string' },
        description: 'Replace choices. Use [] to remove all choices.',
      },
    }),
    name: 'update_custom_field_def',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a custom field definition (owner/admin only). Fails if any issues have values for this field.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = input
        if (!Predicate.isString(id) || String.isEmpty(id)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['id is required'])))
        }
        return yield* deleteCustomFieldDef(ctx, id)
      })
    },
    inputSchema: requiredObjectInputSchema(['id'], {
      id: { type: 'string' },
    }),
    name: 'delete_custom_field_def',
  },
]
