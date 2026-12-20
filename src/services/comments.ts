import type { Effect } from 'effect'

import { d1Queries } from '#db/reylo.ts'

import type { DataQueryError } from './errors.ts'
import listCommentsSql from './sql/list-comments.sql'

export interface CommentRow {
  id: string
  body: string
  created_at: number
  updated_at: number
  author_id: string
  author_name: string
  author_email: string
}

/**
 * Caller authorizes the issue, while this query independently enforces tenant scope.
 *
 * @param {D1Database} db Database that stores issues and comments.
 * @param {string} workspaceId Workspace that owns the issue.
 * @param {string} issueId Issue whose comments to read.
 * @returns {Effect.Effect<CommentRow[], DataQueryError>} The issue comments in creation order.
 */
export const listComments = function listComments(
  db: D1Database,
  workspaceId: string,
  issueId: string,
): Effect.Effect<CommentRow[], DataQueryError> {
  return d1Queries(db).run('listComments', listCommentsSql, { issueId, workspaceId })
}
