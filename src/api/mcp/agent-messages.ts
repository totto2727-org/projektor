import { Schema } from 'effect'

import { listMessages, postMessage } from '#api/services/agent-messages.ts'
import { ListMessagesSchema, PostMessageSchema } from '#contracts/inputs/agent-messages.ts'

import { PLAIN_WRITE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

export const agentMessagesTools: MCPTool[] = [
  {
    annotations: PLAIN_WRITE,
    description: 'Post a coordination message to a workspace or issue channel so the agent fleet can communicate',
    handler(input, ctx) {
      return postMessage(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(PostMessageSchema).schema,
    name: 'post_message',
  },
  {
    annotations: READ,
    description: 'List coordination messages for a workspace or issue channel, in chronological order',
    handler(input, ctx) {
      return listMessages(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListMessagesSchema).schema,
    name: 'list_messages',
  },
]
