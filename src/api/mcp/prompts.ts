import { Effect, Predicate, Schema, String } from 'effect'
import { McpSchema, McpServer } from 'effect/ai'

import { composePlaybook } from '#api/services/playbook-compose.ts'

import { publicMcpFailure } from './error-adapter.ts'
import { McpInvocation } from './invocation.ts'

const optionalCount = (value: string | undefined): number | undefined =>
  Predicate.isNotNullish(value) && String.isNonEmpty(value) ? Number(value) : undefined

export const epicGoalPrompt = McpServer.prompt({
  name: 'epic-goal',
  description: 'Compose a standing goal directive for autonomously working an epic (or ticket list) to completion.',
  parameters: {
    epicRef: Schema.String.annotate({ description: 'Epic ref, e.g. PROJ-596' }),
    variant: Schema.optional(Schema.String.annotate({ description: '"bounded" (default) or "full"' })),
    reviewModel: Schema.optional(Schema.String.annotate({ description: 'Review model name, default "opus"' })),
    cadence: Schema.optional(Schema.String.annotate({ description: 'Ticket review cadence, default 2' })),
    checkpointInterval: Schema.optional(
      Schema.String.annotate({ description: 'Human checkpoint interval in tickets, default 10' }),
    ),
  },
  content: (args) =>
    Effect.gen(function* () {
      const { service } = yield* McpInvocation
      return yield* Effect.tryPromise({
        try: async () => {
          const { cadence: cadenceText, checkpointInterval: checkpointText, ...params } = args
          const cadence = optionalCount(cadenceText)
          const checkpointInterval = optionalCount(checkpointText)
          const { directive } = await composePlaybook(service, {
            name: 'epic-goal',
            params: {
              ...params,
              ...(Predicate.isNotNullish(cadence) ? { cadence } : undefined),
              ...(Predicate.isNotNullish(checkpointInterval) ? { checkpointInterval } : undefined),
            },
          })
          return directive
        },
        catch: (error) => new McpSchema.McpErrorBase(publicMcpFailure(error)),
      })
    }),
})
