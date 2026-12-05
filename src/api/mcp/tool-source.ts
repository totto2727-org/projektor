import { Array, Cause, Effect, Iterable, Predicate, Schema } from 'effect'
import { McpSchema, McpServer } from 'effect/ai'

import { pluginRegistry } from '#api/plugins/registry.ts'
import { ValidationError } from '#contracts/errors.ts'

import { TOOL_DOMAIN_SLUGS, toolNamesForDomains } from './catalog.ts'
import { coreMCPTools } from './core-tools.ts'
import type { ToolErrorResult } from './error-adapter.ts'
import { publicMcpFailure, toToolError, toValidationToolError } from './error-adapter.ts'
import { McpInvocation } from './invocation.ts'
import type { MCPTool } from './types.ts'
import type { ArgIssue } from './validate-args.ts'
import { validateToolArgs } from './validate-args.ts'

const allTools = (workspaceId: string): MCPTool[] => [
  ...coreMCPTools,
  ...pluginRegistry.getToolsForWorkspace(workspaceId),
]
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Workspace plugins expose arbitrary JSON Schema objects; validate them against the Effect MCP descriptor at publication.
const decodeTool = Schema.decodeUnknownEffect(McpSchema.Tool)

const list = Effect.gen(function* () {
  const { service, url } = yield* McpInvocation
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
  const tools = allTools(service.workspaceId)
  const allowed = toolNamesForDomains(requested)
  const selected = Array.isArrayNonEmpty(requested) ? tools.filter((tool) => allowed.has(tool.name)) : tools
  return yield* Effect.forEach(selected, ({ name, description, inputSchema, annotations }) =>
    decodeTool({
      name,
      description,
      inputSchema,
      ...(Predicate.isNotNullish(annotations) ? { annotations } : undefined),
    }),
  ).pipe(Effect.mapError((error) => new McpSchema.McpErrorBase(publicMcpFailure(error))))
})

const argumentFailure = (issues: Array.NonEmptyArray<ArgIssue>): ToolErrorResult => {
  const fieldErrors = new Map<string, string[]>()
  Iterable.forEach(issues, ({ path, message }) => {
    const messages = fieldErrors.get(path)
    if (Predicate.isNotNullish(messages)) {
      messages.push(message)
    } else {
      fieldErrors.set(path, [message])
    }
  })
  const missing = issues.filter((issue) => issue.message === 'is required').map((issue) => issue.path)
  const formErrors = missing.length === issues.length ? [`Missing required argument(s): ${missing.join(', ')}`] : []
  return toValidationToolError(new ValidationError({ formErrors, fieldErrors: Object.fromEntries(fieldErrors) }))
}

const safeFailureDetails = (error: unknown): { message: string; data?: unknown } => {
  const { message, data } = publicMcpFailure(error)
  return { message, data }
}

const call = Effect.fn('projektor.mcp.callTool')(function* (name: string, args: Readonly<Record<string, unknown>>) {
  const { service } = yield* McpInvocation
  const tool = allTools(service.workspaceId).find((candidate) => candidate.name === name)
  if (!tool) {
    return yield* new Cause.NoSuchElementError(`Unknown tool: ${name}`)
  }
  // Official dynamic tool sources describe JSON Schema but leave argument validation to the source.
  const issues = validateToolArgs(tool.inputSchema, args)
  if (Array.isArrayNonEmpty(issues)) {
    return new McpSchema.CallToolResult(argumentFailure(issues))
  }
  return yield* Effect.tryPromise({
    try: async () => {
      const invocation = tool.handler(args, service)
      return Effect.isEffect(invocation) ? invocation : Effect.succeed(await invocation)
    },
    catch: (error) => error,
  }).pipe(
    Effect.flatten,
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
