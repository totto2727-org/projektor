import { Effect, Schema } from 'effect'

import { createTaskStatus, deleteTaskStatus, listTaskStatuses, updateTaskStatus } from '#api/services/task-statuses.ts'
import { EMPTY_OBJECT_INPUT_SCHEMA, EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import { CreateTaskStatusSchema, UpdateTaskStatusFields } from '#contracts/inputs/task-statuses.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const TaskStatusIdInput = Schema.Struct({ id: EntityIdSchema })
const UpdateTaskStatusMcpInput = Schema.Struct({
  id: EntityIdSchema,
  ...UpdateTaskStatusFields.fields,
})

const decodeTaskStatusId = Schema.decodeUnknownResult(TaskStatusIdInput)

export const taskStatusesTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List all task statuses configured for the workspace',
    handler(_input, ctx) {
      return listTaskStatuses(ctx)
    },
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'list_task_statuses',
  },
  {
    annotations: CREATE,
    description: 'Create a new task status for the workspace (owner/admin only)',
    handler(input, ctx) {
      return createTaskStatus(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateTaskStatusSchema).schema,
    name: 'create_task_status',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Update a task status (owner/admin only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeTaskStatusId, input)
        const { id: _id, ...fields } = input
        return yield* updateTaskStatus(ctx, id, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateTaskStatusMcpInput).schema,
    name: 'update_task_status',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a task status (owner/admin only). Fails if the status is in use or is the default.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeTaskStatusId, input)
        return yield* deleteTaskStatus(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(TaskStatusIdInput).schema,
    name: 'delete_task_status',
  },
]
