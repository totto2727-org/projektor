import { Effect, Schema } from 'effect'

import { createTaskType, deleteTaskType, listTaskTypes, updateTaskType } from '#api/services/task-types.ts'
import { EMPTY_OBJECT_INPUT_SCHEMA, EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import { CreateTaskTypeSchema, UpdateTaskTypeFields } from '#contracts/inputs/task-types.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const TaskTypeIdInput = Schema.Struct({ id: EntityIdSchema })
const UpdateTaskTypeMcpInput = Schema.Struct({
  id: EntityIdSchema,
  ...UpdateTaskTypeFields.fields,
})

const decodeTaskTypeId = Schema.decodeUnknownResult(TaskTypeIdInput)

export const taskTypesTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List all task types configured for the workspace',
    handler(_input, ctx) {
      return listTaskTypes(ctx)
    },
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'list_task_types',
  },
  {
    annotations: CREATE,
    description: 'Create a new task type for the workspace (owner/admin only)',
    handler(input, ctx) {
      return createTaskType(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateTaskTypeSchema).schema,
    name: 'create_task_type',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Update a task type (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeTaskTypeId, input)
        const { id: _id, ...fields } = input
        return yield* updateTaskType(ctx, id, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateTaskTypeMcpInput).schema,
    name: 'update_task_type',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a task type (owner/admin only). Fails if the type is in use by any issues.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeTaskTypeId, input)
        return yield* deleteTaskType(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(TaskTypeIdInput).schema,
    name: 'delete_task_type',
  },
]
