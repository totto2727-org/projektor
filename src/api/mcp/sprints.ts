import { Effect, String, Predicate } from 'effect'

import {
  completeSprint,
  createSprint,
  deleteSprint,
  getSprint,
  listSprints,
  moveIssuesToSprint,
  updateSprint,
} from '#api/services/sprints.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { SPRINT_CLEAR_FIELDS } from '#contracts/inputs/sprints.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, PLAIN_WRITE, READ } from './annotations.ts'
import { requiredObjectInputSchema, describedInputProperty } from './input-schema.ts'
import type { MCPTool } from './types.ts'

export const sprintsTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List sprints for a project, ordered by creation date',
    handler(input, ctx) {
      return listSprints(ctx, input)
    },
    inputSchema: requiredObjectInputSchema(['projectId'], {
      projectId: describedInputProperty('string', 'Project UUID'),
    }),
    name: 'list_sprints',
  },
  {
    annotations: READ,
    description: 'Get a sprint by ID',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = input
        if (!Predicate.isString(id) || String.isEmpty(id)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['id is required'])))
        }
        return yield* getSprint(ctx, id)
      })
    },
    inputSchema: requiredObjectInputSchema(['id'], {
      id: describedInputProperty('string', 'Sprint UUID'),
    }),
    name: 'get_sprint',
  },
  {
    annotations: CREATE,
    description: 'Create a new sprint in a project',
    handler(input, ctx) {
      return createSprint(ctx, input)
    },
    inputSchema: requiredObjectInputSchema(['projectId', 'name'], {
      projectId: { type: 'string' },
      name: { type: 'string' },
      goal: describedInputProperty('string', 'Sprint goal description'),
      startDate: describedInputProperty('number', 'Unix timestamp for sprint start'),
      endDate: describedInputProperty('number', 'Unix timestamp for sprint end'),
    }),
    name: 'create_sprint',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Update sprint name, goal, status or dates. Use clear to remove optional fields.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id, ...fields } = input
        if (!Predicate.isString(id) || String.isEmpty(id)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['id is required'])))
        }
        return yield* updateSprint(ctx, id, fields)
      })
    },
    inputSchema: requiredObjectInputSchema(['id'], {
      id: { type: 'string' },
      name: { type: 'string' },
      goal: { type: 'string' },
      status: { type: 'string', enum: ['planned', 'active', 'completed'] },
      startDate: { type: 'number' },
      endDate: { type: 'number' },
      clear: {
        type: 'array',
        items: { type: 'string', enum: SPRINT_CLEAR_FIELDS },
        minItems: 1,
        maxItems: SPRINT_CLEAR_FIELDS.length,
        description: 'Optional fields to remove instead of setting them',
      },
    }),
    name: 'update_sprint',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Mark an active sprint as completed',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = input
        if (!Predicate.isString(id) || String.isEmpty(id)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['id is required'])))
        }
        return yield* completeSprint(ctx, id)
      })
    },
    inputSchema: requiredObjectInputSchema(['id'], {
      id: describedInputProperty('string', 'Sprint UUID'),
    }),
    name: 'complete_sprint',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a sprint (issues in the sprint will have their sprint_id cleared)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = input
        if (!Predicate.isString(id) || String.isEmpty(id)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['id is required'])))
        }
        return yield* deleteSprint(ctx, id)
      })
    },
    inputSchema: requiredObjectInputSchema(['id'], {
      id: describedInputProperty('string', 'Sprint UUID'),
    }),
    name: 'delete_sprint',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Bulk move issues into a sprint by setting their sprint_id',
    handler(input, ctx) {
      return moveIssuesToSprint(ctx, input)
    },
    inputSchema: requiredObjectInputSchema(['sprintId', 'issueIds'], {
      sprintId: describedInputProperty('string', 'Target sprint UUID'),
      issueIds: { type: 'array', items: { type: 'string' }, description: 'Issue UUIDs to move (max 500)' },
    }),
    name: 'move_issues_to_sprint',
  },
]
