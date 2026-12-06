import { Schema } from 'effect'

import { IssueCommentText } from '#contracts/free-text.ts'

export const ListCommentsSchema = Schema.Struct({ issueId: Schema.String })
export const DeleteCommentSchema = Schema.Struct({ ...ListCommentsSchema.fields, commentId: Schema.String })
export const AddCommentSchema = Schema.Struct({ ...ListCommentsSchema.fields, body: IssueCommentText })
export const UpdateCommentSchema = Schema.Struct({ ...DeleteCommentSchema.fields, body: IssueCommentText })

// The URL owns both identifiers. Unrelated extra fields do not supply author identity.
export const CommentBody = Schema.Struct({
  body: IssueCommentText,
  issueId: Schema.optionalKey(Schema.Never),
  commentId: Schema.optionalKey(Schema.Never),
})
