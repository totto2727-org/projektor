import { Effect, Schema } from 'effect'

import { addComment, deleteComment, listComments, updateComment } from '#api/services/comments.ts'
import {
  AddCommentSchema,
  DeleteCommentSchema,
  ListCommentsSchema,
  UpdateCommentSchema,
} from '#contracts/inputs/comments.ts'

import { DESTRUCTIVE, IDEMPOTENT_WRITE, PLAIN_WRITE, READ } from './annotations.ts'
import { toPage } from './serialize.ts'
import type { MCPTool } from './types.ts'

export const commentsTools: MCPTool[] = [
  {
    annotations: READ,
    description: 'List comments on an issue. Returns `{items}` (see /projektor/agents/response-conventions/).',
    handler(input, ctx) {
      return Effect.gen(function* () {
        return toPage(yield* listComments(ctx, input))
      })
    },
    inputSchema: Schema.toJsonSchemaDocument(ListCommentsSchema).schema,
    name: 'list_comments',
  },
  {
    annotations: PLAIN_WRITE,
    description: 'Add a comment to an issue',
    handler(input, ctx) {
      return addComment(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(AddCommentSchema).schema,
    name: 'add_comment',
  },
  {
    annotations: IDEMPOTENT_WRITE,
    description: 'Update the body of a comment (author only)',
    handler(input, ctx) {
      return updateComment(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(UpdateCommentSchema).schema,
    name: 'update_comment',
  },
  {
    annotations: DESTRUCTIVE,
    description: 'Delete a comment (author, admin, or owner)',
    handler(input, ctx) {
      return deleteComment(ctx, input)
    },
    inputSchema: Schema.toJsonSchemaDocument(DeleteCommentSchema).schema,
    name: 'delete_comment',
  },
]
