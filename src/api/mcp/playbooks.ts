import { Effect, Schema } from 'effect'

import { composePlaybook } from '#api/services/playbook-compose.ts'
import { getPlaybook, listPlaybooks } from '#api/services/playbooks.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { ComposePlaybookSchema } from '#contracts/inputs/playbooks.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { PLAIN_WRITE, READ } from './annotations.ts'
import { objectInputSchema, describedInputProperty } from './input-schema.ts'
import type { MCPTool } from './types.ts'

const { schema: composeInputSchema } = Schema.toJsonSchemaDocument(ComposePlaybookSchema)

export const playbooksTools: MCPTool[] = [
  {
    annotations: READ,
    description:
      'List shipped agent playbooks — generic, reusable working patterns (e.g. epic-goal). ' +
      'Returns name/title/description/whenToUse for each; call get_playbook(name) for the full body.',
    handler(_input, ctx) {
      return listPlaybooks(ctx)
    },
    inputSchema: objectInputSchema(),
    name: 'list_playbooks',
  },
  {
    annotations: READ,
    description: "Fetch a shipped playbook's full content by name.",
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { name } = input
        if (!isNonEmptyText(name)) {
          return yield* Effect.fail(new ValidationError(validationIssues(['name is required'])))
        }
        return yield* getPlaybook(ctx, name)
      })
    },
    inputSchema: {
      type: 'object',
      properties: {
        name: describedInputProperty('string', 'Playbook name, e.g. "epic-goal"'),
      },
      required: ['name'],
    },
    name: 'get_playbook',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      'Fill a playbook template server-side using live project data (epic title, open child ' +
      'count, agent WIP limit). For "epic-goal": params.epicRef is required; ' +
      'params.variant (bounded|full, default bounded), params.reviewModel (default "opus"), ' +
      'params.cadence (default 2), and params.checkpointInterval (default 10) are optional.',
    handler(input, ctx) {
      return Effect.gen(function* () {
        const result = yield* composePlaybook(ctx, input)
        return result
      })
    },
    inputSchema: composeInputSchema,
    name: 'compose_playbook',
  },
]
