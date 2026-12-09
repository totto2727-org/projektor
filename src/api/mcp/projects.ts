import { Effect, Schema } from 'effect'

import { createProject, deleteProject, getProject, listProjects, updateProject } from '#api/services/projects.ts'
import { EntityIdSchema, decodeEffectWith } from '#contracts/inputs/common.ts'
import { CreateProjectSchema, ListProjectsOptionsSchema, UpdateProjectFields } from '#contracts/inputs/projects.ts'

import { CREATE, DESTRUCTIVE, IDEMPOTENT_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const ProjectIdInput = Schema.Struct({
  id: EntityIdSchema.annotate({ description: 'Project ID' }),
})
const UpdateProjectMcpInput = Schema.Struct({
  id: EntityIdSchema.annotate({ description: 'Project ID' }),
  ...UpdateProjectFields.fields,
})

const decodeProjectId = Schema.decodeUnknownResult(ProjectIdInput)

export const projectsTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List projects in the workspace. Archived projects are excluded by default.',
    handler(input, ctx) {
      return listProjects(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListProjectsOptionsSchema).schema,
    name: 'list_projects',
  },
  {
    annotations: CREATE,
    description: 'Create a new project in the workspace',
    handler(input, ctx) {
      return createProject(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateProjectSchema).schema,
    name: 'create_project',
  },
  {
    annotations: READ,
    description: 'Get a project by ID',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeProjectId, input)
        return yield* getProject(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(ProjectIdInput).schema,
    name: 'get_project',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description:
      'Update a project name, description, agent WIP limit, or archived state (owner/admin only). Set archived: true to hide it from the default project list, false to restore it.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeProjectId, input)
        const { id: _id, ...fields } = input
        return yield* updateProject(ctx, id, fields)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateProjectMcpInput).schema,
    name: 'update_project',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a project and all its issues (owner only)',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { id } = yield* decodeEffectWith(decodeProjectId, input)
        return yield* deleteProject(ctx, id)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(ProjectIdInput).schema,
    name: 'delete_project',
  },
]
