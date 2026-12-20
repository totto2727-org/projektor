import { Schema } from 'effect'

import {
  endAgent,
  finishWork,
  heartbeatAgent,
  listActiveAgents,
  registerAgent,
  startWork,
} from '#api/services/agents.ts'
import {
  AgentSessionIdSchema,
  FinishWorkSchema,
  ListActiveAgentsSchema,
  RegisterAgentSchema,
  StartWorkSchema,
} from '#contracts/inputs/agents.ts'

import { PLAIN_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

export const agentsTools: MCPTool[] = [
  {
    annotations: PLAIN_WRITE,
    description:
      'Register an agent session and claim an issue (plus files, if given) in one call — ' +
      'replaces register_agent + claim_issue + claim_files + post_message. All-or-nothing with ' +
      'compensating cleanup: on any conflict (same errors as claim_issue/claim_files) the session is ' +
      'ended and nothing is left claimed. If the process crashes mid-call, the same claims become ' +
      "reclaimable once the session's heartbeat goes stale (120s).",
    handler(input, ctx) {
      return startWork(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(StartWorkSchema).schema,
    name: 'start_work',
  },
  {
    annotations: PLAIN_WRITE,
    description:
      'Optionally transition an issue (completion-report rules apply, same as update_issue), then ' +
      'release every claim/lease the session holds and end it — replaces update_issue + ' +
      'release_issue + release_files + end_agent.',
    handler(input, ctx) {
      return finishWork(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(FinishWorkSchema).schema,
    name: 'finish_work',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Register an agent session, optionally linked to an issue',
    handler(input, ctx) {
      return registerAgent(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(RegisterAgentSchema).schema,
    name: 'register_agent',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Send a heartbeat to keep an agent session active',
    handler(input, ctx) {
      return heartbeatAgent(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(AgentSessionIdSchema).schema,
    name: 'heartbeat_agent',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'End an agent session',
    handler(input, ctx) {
      return endAgent(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(AgentSessionIdSchema).schema,
    name: 'end_agent',
  },
  {
    annotations: READ,
    description:
      'List agent sessions in the workspace, optionally filtered by issue or project. An ended ' +
      'session is never returned. Live entries only by default — a session that has stopped ' +
      'heartbeating is also excluded; pass includeStale:true to include those too. Each entry ' +
      'carries a `live` flag (false when its heartbeat has gone stale) and, when tied to an issue, ' +
      'that issue\'s ref (e.g. "PROJ-857") as issueRef.',
    handler(input, ctx) {
      return listActiveAgents(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListActiveAgentsSchema).schema,
    name: 'list_active_agents',
  },
]
