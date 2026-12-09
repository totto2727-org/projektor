import { Array, Cause, Effect, Predicate, Schema } from 'effect'
import { McpSchema, McpServer } from 'effect/ai'

import { TOOL_DOMAIN_SLUGS, toolNamesForDomains } from './catalog.ts'
import { coreMCPTools } from './core-tools.ts'
import { publicMcpFailure, toToolError } from './error-adapter.ts'
import { McpInvocation } from './invocation.ts'

// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Core tool JSON Schema descriptors are validated against Effect's McpSchema.Tool at publication.
const decodeTool = Schema.decodeUnknownEffect(McpSchema.Tool)

const list = Effect.gen(function* () {
  const { url } = yield* McpInvocation
  const domainSlugs =
    url.searchParams
      .get('domains')
      ?.split(',')
      .map((domain) => domain.trim())
      .filter(Boolean) ?? []
  const requested = Array.dedupe(domainSlugs)
  const invalid = requested.filter((slug) => !TOOL_DOMAIN_SLUGS.includes(slug))
  if (Array.isArrayNonEmpty(invalid)) {
    return yield* new McpSchema.InvalidParams({
      message: `Unknown domain slug(s): ${invalid.join(', ')}. Valid domains: ${TOOL_DOMAIN_SLUGS.join(', ')}`,
    })
  }
  const allowed = toolNamesForDomains(requested)
  const selected = Array.isArrayNonEmpty(requested)
    ? coreMCPTools.filter((tool) => allowed.has(tool.name))
    : coreMCPTools
  return yield* Effect.forEach(selected, ({ name, description, inputSchema, annotations }) =>
    decodeTool({
      name,
      description,
      inputSchema,
      ...(Predicate.isNotNullish(annotations) ? { annotations } : undefined),
    }),
  ).pipe(Effect.mapError((error) => new McpSchema.McpErrorBase(publicMcpFailure(error))))
})

const safeFailureDetails = (error: unknown): { message: string; data?: unknown } => {
  const { message, data } = publicMcpFailure(error)
  return { message, data }
}

const call = Effect.fn('projektor.mcp.callTool')(function* (name: string, args: Readonly<Record<string, unknown>>) {
  const { service } = yield* McpInvocation
  const tool = coreMCPTools.find((candidate) => candidate.name === name)
  if (!tool) {
    return yield* new Cause.NoSuchElementError(`Unknown tool: ${name}`)
  }
  return yield* Effect.suspend(() => tool.handler(args, service)).pipe(
    Effect.map((result) => {
      const text = JSON.stringify(result)
      return new McpSchema.CallToolResult({ content: [{ type: 'text', text }] })
    }),
    Effect.catchDefect(Effect.fail),
    Effect.matchEffect({
      onSuccess: Effect.succeed,
      onFailure: (error) => {
        const toolError = toToolError(error, { toolName: name, role: service.role })
        return toolError
          ? Effect.succeed(new McpSchema.CallToolResult(toolError))
          : Effect.fail(new McpSchema.InternalError(safeFailureDetails(error)))
      },
    }),
  )
})

export const toolSource = McpServer.toolSource({ list, call })
