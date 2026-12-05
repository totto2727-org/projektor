import { Schema } from 'effect'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'

import { HTTP_SEE_OTHER } from './contract.ts'

export const EDIT_COMMENT_PATH = '/issues/comments/edit'
export const DELETE_COMMENT_PATH = '/issues/comments/delete'
export const issueCommentsAnchor = 'issue-comments'

export const CommentTarget = Schema.Struct({
  workspaceSlug: Schema.NonEmptyString,
  projectId: Schema.NonEmptyString,
  issueId: Schema.NonEmptyString,
  commentId: Schema.NonEmptyString,
})
export const CommentDraft = Schema.Struct({ ...CommentTarget.fields, body: Schema.String })
export const CommentBody = Schema.Trim.pipe(Schema.decodeTo(Schema.NonEmptyString)).check(
  Schema.isMaxLength(MAX_ISSUE_COMMENT_LENGTH),
)
export const CommentAccess = Schema.Struct({ ownIds: Schema.Array(Schema.String), mayModerate: Schema.Boolean })

const form = HttpApiSchema.asFormUrlEncoded()
const redirect = HttpApiSchema.Empty(HTTP_SEE_OTHER)
const edit = HttpApiEndpoint.post('edit', EDIT_COMMENT_PATH, { payload: form(CommentDraft), success: redirect })
const deleteComment = HttpApiEndpoint.post('delete', DELETE_COMMENT_PATH, {
  payload: form(CommentTarget),
  success: redirect,
})
export const commentWrites = HttpApi.make('ProjektorIssueCommentWrites').add(
  HttpApiGroup.make('comments').add(edit, deleteComment),
)
