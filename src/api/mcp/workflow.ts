import { Schema } from 'effect'

import { getWorkflow } from '#api/services/workflow.ts'
import { GetWorkflowSchema } from '#contracts/inputs/workflow.ts'

import { READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

export const workflowTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      'Fetch the canonical agent workflow spec: definition of ready, state machine, human gates, ' +
      'completion report requirements, and WIP limits. Call this before claiming work. Returns a ' +
      'content `version` (a stable hash — unchanged unless the spec content changes). Pass a ' +
      'previously-returned version back as `ifVersion` to skip re-reading an unchanged spec: a ' +
      'match returns just `{ unchanged: true, version }` instead of the full content.',
    handler(input, ctx) {
      return getWorkflow(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(GetWorkflowSchema).schema,
    name: 'get_workflow',
  },
]
