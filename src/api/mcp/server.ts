import { Layer } from 'effect'
import { McpProtocol, McpServer } from 'effect/ai'

import { mcpCapabilityCheck } from './capability-check.ts'
import { epicGoalPrompt } from './prompts.ts'
import { toolSource } from './tool-source.ts'

export const MCP_PATH = '/mcp/:workspaceId'

// Release builds may inject the version. Local and acceptance builds report `dev`.
// oxlint-disable-next-line rules/force-predicate -- The build can leave this ambient identifier undeclared.
const SERVER_VERSION = typeof __PROJEKTOR_VERSION__ === 'string' ? __PROJEKTOR_VERSION__ : 'dev'

const INSTRUCTIONS = [
  'Projektor is an issue tracker and wiki. Use get_issue with an issue ref like PROJ-42, ',
  'get_prioritized_issues to find work, or search_issues and search_wiki to find context. ',
  'Call get_workflow before claiming work for review gates and coordination rules. ',
  'For work across an epic, use the epic-goal prompt or compose_playbook.',
].join('')

const registrations = Layer.merge(toolSource, epicGoalPrompt).pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- Install request scope checks for both tool calls and prompt reads at MCP registration.
  Layer.provide(mcpCapabilityCheck.layer),
)

export const mcpServer = McpServer.layerHttpRequestScoped({
  name: 'projektor',
  version: SERVER_VERSION,
  path: MCP_PATH,
  instructions: INSTRUCTIONS,
  protocols: [McpProtocol.v2026_07_28],
  registrations,
  cacheHints: { tools: { ttl: '1 minute', cacheScope: 'private' } },
})
