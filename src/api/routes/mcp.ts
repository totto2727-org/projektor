import { String, Array, Iterable, Predicate } from 'effect'
import { Hono } from 'hono'
import type { Context } from 'hono'

import { insufficientScopeChallenge } from '#api/auth/challenge.ts'
import { jsonBody } from '#api/http/body.ts'
import { agentMessagesTools } from '#api/mcp/agent-messages.ts'
import { agentsTools } from '#api/mcp/agents.ts'
import { TOOL_DOMAIN_SLUGS, toolNamesForDomains } from '#api/mcp/catalog.ts'
import { codeHeatmapTools } from '#api/mcp/code-heatmap.ts'
import { commentsTools } from '#api/mcp/comments.ts'
import { customFieldsTools } from '#api/mcp/custom-fields.ts'
import type { ToolErrorResult } from '#api/mcp/error-adapter.ts'
import { toMcpError, toToolError, toValidationToolError } from '#api/mcp/error-adapter.ts'
import { feedbackTools } from '#api/mcp/feedback.ts'
import { fileClaimsTools } from '#api/mcp/file-claims.ts'
import { filesTools } from '#api/mcp/files.ts'
import { flowMetricsTools } from '#api/mcp/flow-metrics.ts'
import { groupsTools } from '#api/mcp/groups.ts'
import { issueLeasesTools } from '#api/mcp/issue-leases.ts'
import { issueLinksTools } from '#api/mcp/issue-links.ts'
import { issuesTools } from '#api/mcp/issues.ts'
import {
  JSON_RPC_INSUFFICIENT_SCOPE,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_PARSE_ERROR,
  JSON_RPC_VERSION,
  jsonRpcError,
  jsonRpcResult,
} from '#api/mcp/json-rpc.ts'
import { playbooksTools } from '#api/mcp/playbooks.ts'
import { projectActivityTools } from '#api/mcp/project-activity.ts'
import { projectsTools } from '#api/mcp/projects.ts'
import { getPrompt, listPrompts } from '#api/mcp/prompts.ts'
import { sprintsTools } from '#api/mcp/sprints.ts'
import { taskStatusesTools } from '#api/mcp/task-statuses.ts'
import { taskTypesTools } from '#api/mcp/task-types.ts'
import type { MCPTool } from '#api/mcp/types.ts'
import type { ArgIssue } from '#api/mcp/validate-args.ts'
import { validateToolArgs } from '#api/mcp/validate-args.ts'
import { wikiTools } from '#api/mcp/wiki.ts'
// oxlint-disable-next-line import/max-dependencies -- This route registers the core tool groups in catalog order and appends workspace plugins for JSON-RPC dispatch.
import { workflowTools } from '#api/mcp/workflow.ts'
import { workspacesTools } from '#api/mcp/workspaces.ts'
import { pluginRegistry } from '#api/plugins/registry.ts'
import { ctxFromHono } from '#api/services/types.ts'
import { getWorkflow } from '#api/services/workflow.ts'
import { capabilityForMcpTool, tokenAllows } from '#contracts/auth-scopes.ts'
import type { Capability } from '#contracts/auth-scopes.ts'
import { ValidationError, validationIssues } from '#contracts/errors.ts'
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN } from '#contracts/http-status.ts'
import type { HonoEnv } from '#types'

/*
 * __PROJEKTOR_VERSION__ is injected by esbuild --define at release-build time
 * (scripts/build-release.sh); it's absent in local `wrangler dev` and tests.
 * The dogfood deploy (local wrangler-OAuth post-commit hook, outside this repo) also
 * skips build-release.sh, so dogfood intentionally reports "dev" here - only versioned
 * release tarballs carry a real version string.
 */
// oxlint-disable-next-line rules/force-predicate -- Release builds inject this identifier. The development runtime can leave it undeclared.
const SERVER_VERSION = typeof __PROJEKTOR_VERSION__ === 'string' ? __PROJEKTOR_VERSION__ : 'dev'

/*
 * PROJ-454: tools/list cache hint (2026-07-28 spec's cacheable-list-responses
 * addition, SEP-2549). The plugin registry has no change hook to invalidate
 * on, so this is a conservative TTL rather than an exact bound.
 */
const TOOLS_LIST_TTL_MS = 60_000

/*
 * "private" (HTTP Cache-Control semantics, not a projektor-specific value):
 * only the requesting client may cache this response, not a shared
 * intermediary. tools/list is filtered by `?domains=` (PROJ-716), so the
 * cache key must be the full request URL including the query string, not
 * the path alone — see AGENTS.md. This is an advisory hint; no server-side
 * cache backs it (PROJ-717).
 */
const TOOLS_LIST_CACHE_SCOPE = 'private'

/*
 * Surfaced to every MCP client at `initialize` (the MCP spec's optional
 * `instructions` field). Clients like Claude Code inject this into the model's
 * context. Deliberately a one-paragraph pointer, not a restatement of the rules —
 * the workflow spec (definition of ready, state machine, human gates, WIP limits,
 * fleet coordination) has exactly one home: call `get_workflow` (or see
 * apps/docs/src/content/docs/agents/workflow-spec.md).
 * PROJ-933: takes the current workflow-spec version so agents know they can pass it
 * back as `get_workflow`'s `ifVersion` to skip re-reading an unchanged spec.
 * An unavailable version (hash failed) drops the hint rather than failing the handshake.
 */
const buildServerInstructions = function buildServerInstructions(workflowVersion?: string): string {
  const versionHint =
    Predicate.isNotNullish(workflowVersion) && String.isNonEmpty(workflowVersion)
      ? `Its current version is "${workflowVersion}" — pass that as get_workflow's \`ifVersion\` to skip re-reading an unchanged spec. `
      : ''
  return [
    'Projektor is an MCP-native issue tracker + wiki. Every project-management action a browser user can do ',
    'is available here as a tool. Handy entry points: get_issue accepts a ref like "PROJ-42"; ',
    'get_prioritized_issues answers "what should I work on next?"; search_issues / search_wiki ground you in ',
    'existing context. Call get_workflow before claiming work — it returns the definition of ready, the state ',
    'machine, human review gates, and fleet coordination rules. ',
    versionHint,
    'Working an epic end-to-end? Call ',
    'get_playbook("epic-goal") (or compose_playbook to have it filled in with the epic\'s live data).',
  ].join('')
}

export const mcpRouter = new Hono<HonoEnv>()

/*
 * Exported for the parity test in src/api/test-node, which asserts this
 * array agrees with mcp/catalog.ts on both membership and order. Not part of the
 * runtime surface — nothing else should import it.
 */
export const coreMCPTools: MCPTool[] = [
  ...workspacesTools,
  ...groupsTools,
  ...projectsTools,
  ...projectActivityTools,
  ...issuesTools,
  ...issueLinksTools,
  ...commentsTools,
  ...wikiTools,
  ...filesTools,
  ...taskTypesTools,
  ...taskStatusesTools,
  ...customFieldsTools,
  ...sprintsTools,
  ...feedbackTools,
  ...agentsTools,
  ...fileClaimsTools,
  ...issueLeasesTools,
  ...agentMessagesTools,
  ...workflowTools,
  ...playbooksTools,
  ...flowMetricsTools,
  ...codeHeatmapTools,
]

const getAllTools = function getAllTools(workspaceId: string): MCPTool[] {
  return [...coreMCPTools, ...pluginRegistry.getToolsForWorkspace(workspaceId)]
}

/*
 * PROJ-651: insufficient scope is an HTTP 403 with an RFC 9728 challenge, not a
 * JSON-RPC error inside a 200. A 200 is invisible to a client's step-up flow —
 * Claude hands the error text to the model as a tool result and moves on, so the
 * user reads "please sign in" prose in the chat instead of being offered a Connect
 * button. The JSON-RPC body is kept alongside the status so non-OAuth callers
 * (the existing `pk_` token fleet) still get the same structured -32003 they did
 * before; only the transport-level status and the header are new.
 */
const insufficientScope = function insufficientScope(
  httpContext: Context<HonoEnv>,
  id: unknown,
  required: Capability,
): Response {
  httpContext.header(
    'WWW-Authenticate',
    insufficientScopeChallenge(httpContext.req.url, httpContext.get('workspace').id),
  )
  return httpContext.json(
    jsonRpcError(id, { code: JSON_RPC_INSUFFICIENT_SCOPE, message: `Token lacks '${required}' scope` }),
    HTTP_FORBIDDEN,
  )
}

const dedupe = function dedupe(values: string[]): string[] {
  return [...new Set(values)]
}

const requestedDomains = function requestedDomains(domainsParam: string): string[] {
  return dedupe(
    domainsParam
      .split(',')
      .map((domain) => domain.trim())
      .filter(Boolean),
  )
}

const parseRequest = function parseRequest(
  raw: unknown,
): { body: Record<string, unknown> } | { error: ReturnType<typeof jsonRpcError> } {
  if (!Predicate.isObject(raw) || !Predicate.isString(raw.method)) {
    // oxlint-disable-next-line unicorn/no-null -- JSON-RPC requires a null response ID when the request ID is unknown.
    const id = (Predicate.isObject(raw) ? raw.id : undefined) ?? null
    return { error: jsonRpcError(id, { code: JSON_RPC_INVALID_REQUEST, message: 'Invalid Request' }) }
  }
  if (raw.jsonrpc !== JSON_RPC_VERSION) {
    return { error: jsonRpcError(raw.id, { code: JSON_RPC_INVALID_REQUEST, message: 'Invalid Request' }) }
  }
  return { body: raw }
}

const parseToolCall = function parseToolCall(
  params: unknown,
): { message: string } | { name: string; args: Record<string, unknown> } {
  if (!Predicate.isObject(params) || !Predicate.isString(params.name)) {
    return { message: 'Invalid params: `name` is required' }
  }
  const { name } = params
  const args = params.arguments ?? {}
  if (!Predicate.isObject(args)) {
    return { message: 'Invalid params: `arguments` must be an object' }
  }
  return { name, args }
}

const argumentFailure = function argumentFailure(argIssues: ArgIssue[]): ToolErrorResult {
  const fieldErrors: Record<string, string[]> = {}
  Iterable.forEach(argIssues, (issue) => {
    fieldErrors[issue.path] = [...(fieldErrors[issue.path] ?? []), issue.message]
  })
  const missing = argIssues.filter((issue) => issue.message === 'is required').map((issue) => issue.path)
  const formErrors = missing.length === argIssues.length ? [`Missing required argument(s): ${missing.join(', ')}`] : []
  return toValidationToolError(new ValidationError(validationIssues(formErrors, fieldErrors)))
}

const mcpErrorResponse = function mcpErrorResponse(
  httpContext: Context<HonoEnv>,
  id: unknown,
  error: unknown,
): Response {
  // oxlint-disable-next-line rules/no-raw-crypto -- MCP error data requires one raw UUID occurrence ID per failure.
  const { code, message, data } = toMcpError(error, crypto.randomUUID())
  return httpContext.json(jsonRpcError(id, { code, data, message }))
}

type ToolDescription = Pick<MCPTool, 'name' | 'description' | 'inputSchema' | 'annotations'>

const describeTool = function describeTool(tool: MCPTool): ToolDescription {
  const description: ToolDescription = { name: tool.name, description: tool.description, inputSchema: tool.inputSchema }
  if (tool.annotations) {
    description.annotations = tool.annotations
  }
  return description
}

const listTools = function listTools(httpContext: Context<HonoEnv>, workspace: { id: string }, id: unknown): Response {
  const domainsParam = httpContext.req.query('domains')
  const allTools = getAllTools(workspace.id)
  const requested = Predicate.isNotNullish(domainsParam) ? requestedDomains(domainsParam) : []
  const invalid = requested.filter((slug) => !TOOL_DOMAIN_SLUGS.includes(slug))
  if (Array.isArrayNonEmpty(invalid)) {
    return httpContext.json(
      jsonRpcError(id, {
        code: JSON_RPC_INVALID_PARAMS,
        message: `Unknown domain slug(s): ${invalid.join(', ')}. Valid domains: ${TOOL_DOMAIN_SLUGS.join(', ')}`,
      }),
      HTTP_BAD_REQUEST,
    )
  }
  const allowed = Array.isArrayNonEmpty(requested) ? toolNamesForDomains(requested) : undefined
  const tools = allowed ? allTools.filter((tool) => allowed.has(tool.name)) : allTools
  return httpContext.json(
    jsonRpcResult(id, {
      tools: tools.map((tool) => describeTool(tool)),
      /*
       * PROJ-454: the tool list is workspace-scoped (core tools + the
       * plugin registry's tools for this workspace) and changes rarely,
       * so a short client-side cache is safe.
       */
      ttlMs: TOOLS_LIST_TTL_MS,
      cacheScope: TOOLS_LIST_CACHE_SCOPE,
    }),
  )
}

const initializeRequest = async function initializeRequest(
  httpContext: Context<HonoEnv>,
  body: Record<string, unknown>,
  ctx: ReturnType<typeof ctxFromHono>,
): Promise<Response> {
  /*
   * "2025-11-25" is the latest *legacy* (initialize-handshake) protocol
   * version, not "2026-07-28" — that string denotes the modern per-request
   * `_meta` era, which has no `initialize` method at all. Claiming it here
   * while still running the legacy handshake would be spec-incoherent.
   */
  const { id } = body
  const instructions = await getWorkflow(ctx).then(
    (workflow) => buildServerInstructions(workflow.version),
    () => buildServerInstructions(),
  )
  return httpContext.json(
    jsonRpcResult(id, {
      protocolVersion: '2025-11-25',
      capabilities: { tools: {}, prompts: {} },
      serverInfo: { name: 'projektor', version: SERVER_VERSION },
      instructions,
    }),
  )
}

const executeTool = async function executeTool(
  httpContext: Context<HonoEnv>,
  ctx: ReturnType<typeof ctxFromHono>,
  {
    body,
    tool,
    args,
    name,
  }: { body: Record<string, unknown>; tool: MCPTool; args: Record<string, unknown>; name: string },
): Promise<Response> {
  try {
    const result = await tool.handler(args, ctx)
    return httpContext.json(
      jsonRpcResult(body.id, {
        /*
         * PROJ-931: minified — pretty-printing roughly doubled token cost
         * for agents reading tool results. REST responses are unaffected.
         */
        content: [{ type: 'text', text: JSON.stringify(result) }],
      }),
    )
  } catch (error) {
    /*
     * PROJ-893: service errors (validation, not_found, forbidden, conflict, …) are
     * tool results the model can act on. Only an unexpected internal failure stays a
     * JSON-RPC error, carrying just a request id.
     */
    const toolError = toToolError(error, { toolName: name, role: ctx.role })
    if (toolError) {
      return httpContext.json(jsonRpcResult(body.id, toolError))
    }
    return mcpErrorResponse(httpContext, body.id, error)
  }
}

const callTool = async function callTool(
  httpContext: Context<HonoEnv>,
  body: Record<string, unknown>,
  ctx: ReturnType<typeof ctxFromHono>,
): Promise<Response> {
  /*
   * PROJ-877: params must name a tool; missing `arguments` is treated as {} and
   * checked against the tool's declared required fields, so a handler never
   * destructures undefined into a 500.
   */
  const call = parseToolCall(body.params)
  if ('message' in call) {
    return httpContext.json(jsonRpcError(body.id, { code: JSON_RPC_INVALID_PARAMS, message: call.message }))
  }
  const { name, args } = call
  const tool = getAllTools(httpContext.get('workspace').id).find((candidate) => candidate.name === name)
  if (!tool) {
    return httpContext.json(
      jsonRpcError(body.id, { code: JSON_RPC_METHOD_NOT_FOUND, message: `Tool not found: ${name}` }),
    )
  }
  /*
   * PROJ-877/920: required presence AND types/enums/lengths against the tool's
   * inputSchema, before the handler runs. PROJ-893: a bad argument is a tool
   * execution failure, so it comes back as an isError result naming each field
   * (the model can fix and retry), not as a JSON-RPC protocol error.
   */
  const argIssues = validateToolArgs(tool.inputSchema, args)
  if (Array.isArrayNonEmpty(argIssues)) {
    return httpContext.json(jsonRpcResult(body.id, argumentFailure(argIssues)))
  }

  /*
   * PROJ-17: enforce token scope per-tool. tokenScopes is undefined when
   * auth came from Cloudflare Access / dev bypass — those are role-governed,
   * not scope-restricted, so the check is skipped for them.
   */
  const scopes = httpContext.get('tokenScopes')
  if (scopes) {
    const required = capabilityForMcpTool(name)
    if (!tokenAllows(scopes, required)) {
      return insufficientScope(httpContext, body.id, required)
    }
  }

  return executeTool(httpContext, ctx, { body, tool, args, name })
}

const getPromptResponse = async function getPromptResponse(
  httpContext: Context<HonoEnv>,
  body: Record<string, unknown>,
  ctx: ReturnType<typeof ctxFromHono>,
): Promise<Response> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON-RPC params remain unchecked here; getPrompt handles names and consumes argument fields after scope checks.
  const { name, arguments: promptArgs } = (body.params ?? {}) as {
    name: string
    arguments?: Record<string, string>
  }

  /*
   * PROJ-600: prompts/get delegates to compose_playbook under the hood, so it's
   * gated by the same scope as calling that tool directly.
   */
  const scopes = httpContext.get('tokenScopes')
  if (scopes) {
    const required = capabilityForMcpTool('compose_playbook')
    if (!tokenAllows(scopes, required)) {
      return insufficientScope(httpContext, body.id, required)
    }
  }

  try {
    const result = await getPrompt(ctx, name, promptArgs ?? {})
    return httpContext.json(jsonRpcResult(body.id, result))
  } catch (error) {
    return mcpErrorResponse(httpContext, body.id, error)
  }
}

/*
 * MCP endpoint: POST /mcp/{workspaceId}
 * Implements JSON-RPC 2.0 over HTTP (MCP Streamable HTTP transport)
 *
 * This is a "legacy-era" server per the 2026-07-28 spec's versioning model:
 * it still uses the initialize handshake rather than per-request `_meta`
 * (io.modelcontextprotocol/protocolVersion etc.) and has no server/discover
 * endpoint. That's fine — it was already stateless in practice (no session
 * store, no Mcp-Session-Id, no requirement that `initialize` precede other
 * calls; every request carries everything it needs from the URL/auth
 * headers) and legacy-to-legacy is a fully supported combination. Adopting
 * the "modern" per-request-metadata era is real protocol surface, not a
 * bump — tracked separately, not attempted here. See PROJ-452 and
 * docs/superpowers/specs/2026-07-29-mcp-2026-07-28-update-plan.md.
 */
mcpRouter.post('/:workspaceId', async (httpContext) => {
  const workspace = httpContext.get('workspace') as { id: string }
  /*
   * PROJ-877: malformed JSON is a JSON-RPC parse error (-32700), and a body that
   * isn't a request object is an invalid request (-32600) — neither is a 500.
   */
  const request = await jsonBody(httpContext).then(parseRequest, () => ({
    // oxlint-disable-next-line unicorn/no-null -- JSON-RPC requires a null response ID when the request ID is unknown.
    error: jsonRpcError(null, { code: JSON_RPC_PARSE_ERROR, message: 'Parse error' }),
  }))
  if ('error' in request) {
    return httpContext.json(request.error, HTTP_BAD_REQUEST)
  }
  const { body } = request

  /*
   * PROJ-889: the same full ServiceCtx as REST (waitUntil, realtime hub, auth method +
   * credential), so MCP mutations broadcast and nothing needs an `as ServiceCtx` cast.
   */
  const ctx = ctxFromHono(httpContext)

  switch (body.method) {
    case 'initialize': {
      return initializeRequest(httpContext, body, ctx)
    }

    case 'tools/list': {
      return listTools(httpContext, workspace, body.id)
    }

    case 'tools/call': {
      return callTool(httpContext, body, ctx)
    }

    case 'prompts/list': {
      return httpContext.json(jsonRpcResult(body.id, { prompts: listPrompts() }))
    }

    case 'prompts/get': {
      return getPromptResponse(httpContext, body, ctx)
    }

    default: {
      return httpContext.json(jsonRpcError(body.id, { code: JSON_RPC_METHOD_NOT_FOUND, message: 'Method not found' }))
    }
  }
})
