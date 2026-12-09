import { Effect, Schema } from 'effect'

import { listProjectActivity } from '#api/services/project-activity.ts'
import { ListProjectActivitySchema } from '#contracts/inputs/projects.ts'

import { READ } from './annotations.ts'
import { capPage, toPage } from './serialize.ts'
import type { MCPTool } from './types.ts'

export const projectActivityTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      'List recent activity events for a project across issues, comments, wiki pages, and sprints. ' +
      'Returns `{items}` ordered most-recent first; a result over ~20,000 chars is cut to fit with ' +
      '`truncated:true` (lower `limit` or raise `since`). See /projektor/agents/response-conventions/.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        return capPage(toPage(yield* listProjectActivity(ctx, input)))
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(ListProjectActivitySchema).schema,
    name: 'list_project_activity',
  },
]
