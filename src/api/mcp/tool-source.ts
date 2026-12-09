import { Array, Cause, Effect, Iterable, Predicate, Schema } from 'effect'
import { McpSchema, McpServer } from 'effect/ai'

import { pluginRegistry } from '#api/plugins/registry.ts'
import { ValidationError } from '#contracts/errors.ts'

import { TOOL_DOMAIN_SLUGS, toolNamesForDomains } from './catalog.ts'
import { coreMCPTools } from './core-tools.ts'
import { publicMcpFailure, toToolError, toValidationToolError } from './error-adapter.ts'
import { McpInvocation } from './invocation.ts'
import type { MCPTool } from './types.ts'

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

const safeFailureDetails = (error: unknown): { message: string; data?: unknown } => {
  const { message, data } = publicMcpFailure(error)
  return { message, data }
}

const coreToolNames = new Set(coreMCPTools.map((tool) => tool.name))

const jsonTypeOf = (value: unknown): string => {
  const kind = typeof value
  if (Predicate.isNullish(value)) {
    return kind === 'object' ? 'null' : kind
  }
  return globalThis.Array.isArray(value) ? 'array' : kind
}

const declaredTypesOf = (declared: unknown): string[] => {
  if (globalThis.Array.isArray(declared)) {
    return declared.filter((item) => Predicate.isString(item))
  }
  return Predicate.isString(declared) ? [declared] : []
}

const matchesJsonType = (value: unknown, declared: unknown, nullable: unknown): boolean => {
  const actual = jsonTypeOf(value)
  if (actual === 'null' && nullable === true) {
    return true
  }
  const types = declaredTypesOf(declared)
  if (!Array.isArrayNonEmpty(types)) {
    return true
  }
  return types.some((type) =>
    type === 'integer' ? Predicate.isNumber(value) && Number.isInteger(value) : actual === type,
  )
}

const validatePluginArgs = (
  inputSchema: Readonly<Record<string, unknown>>,
  args: Readonly<Record<string, unknown>>,
): ValidationError | undefined => {
  const fieldErrors = new Map<string, string[]>()
  const required = globalThis.Array.isArray(inputSchema.required)
    ? inputSchema.required.filter((key) => Predicate.isString(key))
    : []
  const requiredSet = new Set(required)
  Iterable.forEach(required, (key) => {
    if (!Object.hasOwn(args, key)) {
      fieldErrors.set(key, ['Missing key'])
    }
  })
  const props = inputSchema.properties
  if (Predicate.isObject(props)) {
    Iterable.forEach(Object.entries<unknown>(props), ([key, sub]) => {
      if (!Object.hasOwn(args, key) || !Predicate.isObject(sub)) {
        return
      }
      const value = args[key]
      if (Predicate.isNullish(value) && !requiredSet.has(key)) {
        return
      }
      const declaredType = 'type' in sub ? sub.type : undefined
      const nullable = 'nullable' in sub ? sub.nullable : undefined
      if (!matchesJsonType(value, declaredType, nullable)) {
        const previous = fieldErrors.get(key) ?? []
        previous.push('Invalid argument type')
        fieldErrors.set(key, previous)
      }
    })
  }
  const entries = [...fieldErrors.entries()]
  if (!Array.isArrayNonEmpty(entries)) {
    return undefined
  }
  return new ValidationError({ formErrors: [], fieldErrors: Object.fromEntries(entries) })
}

const call = Effect.fn('projektor.mcp.callTool')(function* (name: string, args: Readonly<Record<string, unknown>>) {
  const { service } = yield* McpInvocation
  const tool = allTools(service.workspaceId).find((candidate) => candidate.name === name)
  if (!tool) {
    return yield* new Cause.NoSuchElementError(`Unknown tool: ${name}`)
  }
  if (!coreToolNames.has(tool.name)) {
    const pluginIssue = validatePluginArgs(tool.inputSchema, args)
    if (pluginIssue) {
      return new McpSchema.CallToolResult(toValidationToolError(pluginIssue))
    }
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
