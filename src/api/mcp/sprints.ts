import { Effect, Schema } from 'effect'

import {
  completeSprint,
  createSprint,
  deleteSprint,
  getSprint,
  listSprints,
  moveIssuesToSprint,
  updateSprint,
} from '#api/services/sprints.ts'
import { EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import {
  CreateSprintSchema,
  ListSprintsSchema,
  MoveIssuesToSprintSchema,
  UpdateSprintFields,
} from '#contracts/inputs/sprints.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, PLAIN_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const SprintIdInput = Schema.Struct({
  id: EntityIdSchema.annotate({ description: 'Sprint UUID' }),
})
const UpdateSprintMcpInput = Schema.Struct({
  id: EntityIdSchema,
  ...UpdateSprintFields.fields,
})

const decodeSprintId = Schema.decodeUnknownResult(SprintIdInput)

export const sprintsTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List sprints for a project, ordered by creation date',
    handler(input, ctx) {
      return listSprints(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListSprintsSchema).schema,
    name: 'list_sprints',
  },
  {
    annotations: READ,
    description: 'Get a sprint by ID',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeSprintId, input)
        return yield* getSprint(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(SprintIdInput).schema,
    name: 'get_sprint',
  },
  {
    annotations: CREATE,
    description: 'Create a new sprint in a project',
    handler(input, ctx) {
      return createSprint(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateSprintSchema).schema,
    name: 'create_sprint',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Update sprint name, goal, status or dates. Use clear to remove optional fields.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeSprintId, input)
        const { id: _id, ...fields } = input
        return yield* updateSprint(ctx, id, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateSprintMcpInput).schema,
    name: 'update_sprint',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Mark an active sprint as completed',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeSprintId, input)
        return yield* completeSprint(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(SprintIdInput).schema,
    name: 'complete_sprint',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a sprint (issues in the sprint will have their sprint_id cleared)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeSprintId, input)
        return yield* deleteSprint(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(SprintIdInput).schema,
    name: 'delete_sprint',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Bulk move issues into a sprint by setting their sprint_id',
    handler(input, ctx) {
      return moveIssuesToSprint(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(MoveIssuesToSprintSchema).schema,
    name: 'move_issues_to_sprint',
  },
]
