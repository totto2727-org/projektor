import { Effect, Schema } from 'effect'

import { composePlaybook } from '#api/services/playbook-compose.ts'
import { getPlaybook, listPlaybooks } from '#api/services/playbooks.ts'
import { EMPTY_OBJECT_INPUT_SCHEMA, decodeEffectWith } from '#contracts/inputs/common.ts'
import { ComposePlaybookSchema } from '#contracts/inputs/playbooks.ts'

import { PLAIN_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

const GetPlaybookInput = Schema.Struct({
  name: Schema.NonEmptyString.annotate({ description: 'Playbook name, e.g. "epic-goal"' }),
})

const decodeGetPlaybook = Schema.decodeUnknownResult(GetPlaybookInput)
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
    inputSchema: EMPTY_OBJECT_INPUT_SCHEMA,
    name: 'list_playbooks',
  },
  {
    annotations: READ,
    description: "Fetch a shipped playbook's full content by name.",
    handler(input, ctx) {
      return Effect.gen(function* () {
        const { name } = yield* decodeEffectWith(decodeGetPlaybook, input)
        return yield* getPlaybook(ctx, name)
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(GetPlaybookInput).schema,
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
      return composePlaybook(ctx, input)
    },
    inputSchema: composeInputSchema,
    name: 'compose_playbook',
  },
]
