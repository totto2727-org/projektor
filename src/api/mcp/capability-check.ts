import { Effect, Predicate } from 'effect'
import { McpSchema, McpServer } from 'effect/ai'

import { capabilityForMcpTool, tokenAllows } from '#contracts/auth-scopes.ts'

import { McpInvocation } from './invocation.ts'

const INSUFFICIENT_SCOPE_CODE = -32_003

export const mcpCapabilityCheck = McpServer.middleware((effect, { method, target }) =>
  Effect.gen(function* () {
    if (method !== 'tools/call' && method !== 'prompts/get') {
      return yield* effect
    }
    const { scopes, denyScope } = yield* McpInvocation
    const required = capabilityForMcpTool(method === 'tools/call' ? target : 'compose_playbook')
    if (Predicate.isNotNullish(scopes) && !tokenAllows(scopes, required)) {
      denyScope()
      return yield* Effect.fail(
        new McpSchema.McpErrorBase({ code: INSUFFICIENT_SCOPE_CODE, message: `Token lacks '${required}' scope` }),
      )
    }
    return yield* effect
  }),
)
