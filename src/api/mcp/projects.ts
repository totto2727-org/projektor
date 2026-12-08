import { Effect, Predicate } from 'effect'

import { createProject, deleteProject, getProject, listProjects, updateProject } from '#api/services/projects.ts'
import { fieldsInOrder } from '#contracts/ordered-fields.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, READ } from './annotations.ts'
import {
  objectInputSchema,
  requiredObjectInputSchema,
  describedInputProperty,
  requireStringArgument,
} from './input-schema.ts'
import type { MCPTool } from './types.ts'

const agentWipLimit = { type: 'integer', description: 'Project override for the agent work-in-progress limit (1-100)' }

export const projectsTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List projects in the workspace. Archived projects are excluded by default.',
    handler(input, ctx) {
      const includeArchived = Predicate.isBoolean(input.includeArchived) ? input.includeArchived : undefined
      return listProjects(ctx, { includeArchived })
    },
    inputSchema: objectInputSchema({
      includeArchived: describedInputProperty('boolean', 'Include archived projects in the results (default false)'),
    }),
    name: 'list_projects',
  },
  {
    annotations: CREATE,
    description: 'Create a new project in the workspace',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const result = yield* createProject(ctx, input)
        return result
      })
    },
    inputSchema: requiredObjectInputSchema(
      ['name', 'key'],
      fieldsInOrder([
        ['name', describedInputProperty('string', 'Project name, max 100 characters')],
        ['key', describedInputProperty('string', 'Short uppercase identifier, e.g. PROJ (max 10 chars, A-Z0-9)')],
        ['description', describedInputProperty('string', 'Optional description, max 500 characters')],
        ['agentWipLimit', agentWipLimit],
      ]),
    ),
    name: 'create_project',
  },
  {
    annotations: READ,
    description: 'Get a project by ID',
    handler(input, ctx) {
      return getProject(ctx, requireStringArgument(input.id, 'id'))
    },
    inputSchema: requiredObjectInputSchema(['id'], { id: describedInputProperty('string', 'Project ID') }),
    name: 'get_project',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description:
      'Update a project name, description, agent WIP limit, or archived state (owner/admin only). Set archived: true to hide it from the default project list, false to restore it.',
    handler(input, ctx) {
      const { id, ...fields } = input
      return updateProject(ctx, requireStringArgument(id, 'id'), fields)
    },
    inputSchema: requiredObjectInputSchema(
      ['id'],
      fieldsInOrder([
        ['id', describedInputProperty('string', 'Project ID')],
        ['name', describedInputProperty('string', 'New project name')],
        ['description', describedInputProperty('string', 'New description')],
        ['agentWipLimit', agentWipLimit],
        ['archived', describedInputProperty('boolean', 'Archive (true) or unarchive (false)')],
        [
          'clear',
          {
            type: 'array',
            items: { type: 'string', enum: ['agentWipLimit'] },
            minItems: 1,
            maxItems: 1,
            description: 'Restore the default agent WIP limit instead of setting an override',
          },
        ],
      ]),
    ),
    name: 'update_project',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a project and all its issues (owner only)',
    handler(input, ctx) {
      return deleteProject(ctx, requireStringArgument(input.id, 'id'))
    },
    inputSchema: requiredObjectInputSchema(['id'], { id: describedInputProperty('string', 'Project ID') }),
    name: 'delete_project',
  },
]
