import { Schema } from 'effect'

import { createLink, deleteLink, listLinksForIssue } from '#api/services/issue-links.ts'
import { CreateIssueLinkSchema, DeleteIssueLinkSchema, ListIssueLinksSchema } from '#contracts/inputs/issues.ts'

import { CREATE, DESTRUCTIVE, READ } from './annotations.ts'
import type { MCPTool } from './types.ts'

export const issueLinksTools: MCPTool[] = [
  {
    annotations: CREATE,
    description: 'Create a typed link between two issues (blocks, blocked_by, relates_to, duplicates)',
    handler(input, ctx) {
      return createLink(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(CreateIssueLinkSchema).schema,
    name: 'create_issue_link',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete an issue link by ID',
    handler(input, ctx) {
      return deleteLink(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(DeleteIssueLinkSchema).schema,
    name: 'delete_issue_link',
  },
  {
    annotations: READ,
    description: "List all links for an issue (shows effective type from this issue's perspective)",
    handler(input, ctx) {
      return listLinksForIssue(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(ListIssueLinksSchema).schema,
    name: 'list_issue_links',
  },
]
