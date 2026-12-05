import { Schema } from 'effect'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

import { MAX_ISSUE_BODY_LENGTH, MAX_ISSUE_COMMENT_LENGTH, MAX_ISSUE_TITLE_LENGTH } from '#contracts/issue-limits.ts'

export const ISSUES_PATH = '/issues'
export const MY_ISSUES_PATH = '/my-issues'
export const ISSUE_BY_ID_PATH = '/issues/view'
export const ISSUE_DETAIL_PATH = '/projects/:projectSlug/issues/:issueNumber/:titleSlug'
export const CREATE_ISSUE_PATH = '/issues/create'
export const EDIT_ISSUE_PATH = '/issues/edit'
export const UPDATE_STATUS_PATH = '/issues/status'
export const UPDATE_PRIORITY_PATH = '/issues/priority'
export const UPDATE_ASSIGNEE_PATH = '/issues/assignee'
export const ADD_COMMENT_PATH = '/issues/comment'
export const HTTP_SEE_OTHER = 303
export const ISSUE_VIEWS = ['list', 'board', 'backlog'] as const
export const IssueViewSchema = Schema.Literals(ISSUE_VIEWS)
export type IssueView = typeof IssueViewSchema.Type
export const WorkflowViewSchema = Schema.Literals(['board', 'backlog'])
export type WorkflowView = typeof WorkflowViewSchema.Type
export const IssuePriority = Schema.Literals(['urgent', 'high', 'medium', 'low', 'none'])

const WorkspaceFields = { workspaceSlug: Schema.NonEmptyString, projectId: Schema.NonEmptyString }
const IssueFields = { ...WorkspaceFields, issueId: Schema.NonEmptyString }
const WorkflowReturn = {
  returnView: Schema.optional(WorkflowViewSchema),
  returnScope: Schema.optional(Schema.Literal('project')),
}
const NonBlank = Schema.Trim.pipe(Schema.decodeTo(Schema.NonEmptyString))
const Description = Schema.String.check(Schema.isMaxLength(MAX_ISSUE_BODY_LENGTH))
const Title = NonBlank.check(Schema.isMaxLength(MAX_ISSUE_TITLE_LENGTH))

export const CreateIssueForm = Schema.Struct({
  ...WorkspaceFields,
  title: Title,
  body: Schema.optional(Description),
})
export const EditIssueForm = Schema.Struct({ ...IssueFields, title: Schema.String, body: Schema.String })
export const EditIssuePatch = Schema.Struct({ title: Title, body: Description })
export const UpdateStatusForm = Schema.Struct({ ...IssueFields, ...WorkflowReturn, statusId: Schema.NonEmptyString })
export const UpdatePriorityForm = Schema.Struct({ ...IssueFields, ...WorkflowReturn, priority: IssuePriority })
export const UpdateAssigneeForm = Schema.Struct({ ...IssueFields, assigneeId: Schema.String })
export const AddCommentForm = Schema.Struct({
  ...IssueFields,
  body: NonBlank.check(Schema.isMaxLength(MAX_ISSUE_COMMENT_LENGTH)),
})

const form = HttpApiSchema.asFormUrlEncoded()
const seeOther = HttpApiSchema.Empty(HTTP_SEE_OTHER)
const createIssue = HttpApiEndpoint.post('create', CREATE_ISSUE_PATH, {
  payload: form(CreateIssueForm),
  success: seeOther,
})
const editIssue = HttpApiEndpoint.post('edit', EDIT_ISSUE_PATH, {
  payload: form(EditIssueForm),
  success: seeOther,
})
const updateStatus = HttpApiEndpoint.post('status', UPDATE_STATUS_PATH, {
  payload: form(UpdateStatusForm),
  success: seeOther,
})
const updatePriority = HttpApiEndpoint.post('priority', UPDATE_PRIORITY_PATH, {
  payload: form(UpdatePriorityForm),
  success: seeOther,
})
const updateAssignee = HttpApiEndpoint.post('assignee', UPDATE_ASSIGNEE_PATH, {
  payload: form(UpdateAssigneeForm),
  success: seeOther,
})
const addComment = HttpApiEndpoint.post('comment', ADD_COMMENT_PATH, {
  payload: form(AddCommentForm),
  success: seeOther,
})
export const issueWrites = HttpApi.make('ProjektorIssueWrites').add(
  HttpApiGroup.make('issueWrites').add(
    createIssue,
    editIssue,
    updateStatus,
    updatePriority,
    updateAssignee,
    addComment,
  ),
)
