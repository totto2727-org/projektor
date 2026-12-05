import { Array, Schema, Struct } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Native Effect UI SSR is published separately from host-neutral UI.
import { Html, HtmlHead } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect supplies the native button in its Kit entry point.
import { Button } from 'effect/ui/kit'

import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import {
  AttachmentsSchema,
  CommentsSchema,
  IssueSchema,
  LinksSchema,
  MemberSchema,
  StatusesSchema,
} from '#contracts/web-schemas/issues.ts'
import { formatIssueRef } from '@/features/issues/lib/issue-ref.ts'

import { IssueAttachments } from './attachments-page.ts'
import { CommentAccess } from './comments-contract.ts'
import { IssueDiscussion } from './comments-page.ts'
import { ADD_COMMENT_PATH, UPDATE_ASSIGNEE_PATH, UPDATE_STATUS_PATH } from './contract.ts'
import { issuesHref } from './data.ts'
import { IssueContentForm } from './edit-page.ts'
import { IssueRelations } from './relations-page.ts'
import { ReviewTargets } from './review-page.ts'
import { issueControl, issueSubmit } from './styles.ts'

const DetailProps = Schema.Struct({
  brandName: Schema.String,
  workspaceSlug: Schema.String,
  projectId: Schema.String,
  projectName: Schema.String,
  issue: IssueSchema,
  statuses: StatusesSchema,
  members: Schema.Array(MemberSchema),
  comments: CommentsSchema,
  commentAccess: CommentAccess,
  links: LinksSchema,
  attachments: AttachmentsSchema,
  reviewFocused: Schema.optional(Schema.Boolean),
  canEdit: Schema.Boolean,
})
export type IssueDetailProps = typeof DetailProps.Type

export const ISSUE_BODY_SLOT = 'projektor-markdown-issue'

const IssueDescription = Html.component({
  name: 'ProjektorIssueDescription',
  props: DetailProps.mapFields(Struct.pick(['issue', 'canEdit', 'workspaceSlug', 'projectId'])),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { issue, canEdit, workspaceSlug, projectId } = html.props
    const heading = html.h2.class('text-lg font-semibold').children('Description')
    const body = isNonEmptyText(issue.body)
      ? html.div.attr('id', ISSUE_BODY_SLOT).children()
      : html.p.children('No description.')
    const draft = { workspaceSlug, projectId, issueId: issue.id, title: issue.title, body: issue.body ?? '' }
    const edit = canEdit
      ? html.details
          .class('rounded-md border border-border p-4')
          .children(
            html.summary.class('cursor-pointer font-semibold').children('Edit title and description'),
            IssueContentForm(html, { props: { draft } }),
          )
      : undefined
    return html.section.class('space-y-2').children(heading, body, edit)
  },
})

const IssueCommands = Html.component({
  name: 'ProjektorIssueCommands',
  props: DetailProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, issue, statuses, members } = html.props
    const identity = [
      html.input.attrs({ type: 'hidden', name: 'workspaceSlug', value: workspaceSlug }),
      html.input.attrs({ type: 'hidden', name: 'projectId', value: projectId }),
      html.input.attrs({ type: 'hidden', name: 'issueId', value: issue.id }),
    ]
    const statusOptions = statuses.map((status) =>
      html.option
        .key(status.id)
        .attr('value', status.id)
        .selected(issue.status_id === status.id)
        .children(status.name),
    )
    const statusPlaceholder = html.option.attr('value', '').children('Choose a status')
    const statusSelect = html.select
      .class(issueControl)
      .attrs({ name: 'statusId', required: '' })
      .children(statusPlaceholder, statusOptions)
    const statusLabel = html.label.class('grid gap-1').children('Status', statusSelect)
    const statusSubmit = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children('Update status')
    const statusForm = html.form
      .class('flex flex-wrap items-end gap-3')
      .attrs({ method: 'post', action: UPDATE_STATUS_PATH })
      .children(identity, statusLabel, statusSubmit)

    const assigneeOptions = members.map((member) =>
      html.option
        .key(member.id)
        .attr('value', member.id)
        .selected(issue.assignee_id === member.id)
        .children(member.name),
    )
    const unassigned = html.option.attr('value', '').children('Unassigned')
    const assigneeSelect = html.select
      .class(issueControl)
      .attr('name', 'assigneeId')
      .children(unassigned, assigneeOptions)
    const assigneeLabel = html.label.class('grid gap-1').children('Assignee', assigneeSelect)
    const assigneeSubmit = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children('Update assignee')
    const assigneeForm = html.form
      .class('flex flex-wrap items-end gap-3')
      .attrs({ method: 'post', action: UPDATE_ASSIGNEE_PATH })
      .children(identity, assigneeLabel, assigneeSubmit)

    const commentInput = html.textarea
      .class(issueControl)
      .attrs({ name: 'body', rows: '5', maxlength: `${MAX_ISSUE_COMMENT_LENGTH}`, required: '' })
    const commentLabel = html.label.class('grid gap-1').children('New comment', commentInput)
    const commentSubmit = Button(html, { props: { type: 'submit' } })
      .class(`${issueSubmit} justify-self-start`)
      .children('Add comment')
    const commentForm = html.form
      .class('grid gap-3')
      .attrs({ method: 'post', action: ADD_COMMENT_PATH })
      .children(identity, commentLabel, commentSubmit)
    const heading = html.h2.class('text-lg font-semibold').children('Update issue')
    return html.section
      .class('grid gap-3')
      .children(heading, Array.isReadonlyArrayNonEmpty(statuses) ? statusForm : undefined, assigneeForm, commentForm)
  },
})

export const IssueDetailPage = Html.component({
  name: 'ProjektorIssueDetailPage',
  props: DetailProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props: { issue, brandName } }) => [Head.title(`${issue.title} · ${brandName}`), HtmlHead.lang('en')],
  view: (html) => {
    const { comments, issue, workspaceSlug, projectId, projectName, members, canEdit } = html.props
    const assignee = members.find((member) => member.id === issue.assignee_id)
    const reference = formatIssueRef(issue.project_key, issue.number)
    const listHref = issuesHref(workspaceSlug, projectId)
    const back = html.a.class('underline').attr('href', listHref).children('Back to issues')
    const nav = html.nav.attr('aria-label', 'Issue navigation').children(back)
    const focused = html.props.reviewFocused ?? false
    const ref = html.p.class('text-text-muted').children(reference)
    const title = html.h1.class('break-words text-2xl font-bold').children(issue.title)
    const focusedProject = focused ? html.p.class('wrap-anywhere text-text-muted').children(projectName) : undefined
    const header = html.header.class('space-y-2').children(ref, title, focusedProject)
    const metadata = html.dl
      .class('grid grid-cols-2 gap-x-2 gap-y-1')
      .children(
        html.dt.children('Project'),
        html.dd.class('wrap-anywhere').children(projectName),
        html.dt.children('Status'),
        html.dd.children(issue.status_name ?? 'No status'),
        html.dt.children('Priority'),
        html.dd.class('capitalize').children(issue.priority),
        html.dt.children('Assignee'),
        html.dd.children(assignee?.name ?? assignee?.email ?? 'Unassigned'),
      )
    const description = focused ? undefined : IssueDescription(html, { props: html.props })
    const discussion = IssueDiscussion(html, {
      props: { workspaceSlug, projectId, issueId: issue.id, comments, access: html.props.commentAccess },
    })
    const attachments = focused
      ? undefined
      : IssueAttachments(html, {
          props: { attachments: html.props.attachments, workspaceSlug, projectId, issueId: issue.id, canEdit },
        })
    const relations = focused
      ? undefined
      : IssueRelations(html, {
          props: { workspaceSlug, projectId, issueId: issue.id, links: html.props.links, canEdit },
        })
    const commands = canEdit && !focused ? IssueCommands(html, { props: html.props }) : undefined
    return html.main
      .class('page-container max-w-4xl space-y-6')
      .attr('id', 'main-content')
      .children(
        nav,
        header,
        focused ? undefined : metadata,
        description,
        relations,
        attachments,
        ReviewTargets(html, {
          props: {
            attachments: html.props.attachments,
            canEdit,
            focused,
            issue,
            projectId,
            workspaceSlug,
          },
        }),
        discussion,
        commands,
      )
  },
})

export const IssueProblemPage = Html.component({
  name: 'ProjektorIssueProblemPage',
  props: Schema.Struct({ message: Schema.String, back: Schema.String }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title('Issue request not completed · Projektor'), HtmlHead.lang('en')],
  view: (html) =>
    html.main
      .class('page-container space-y-4')
      .children(
        html.h1.class('text-2xl font-bold').children('Issue request not completed'),
        html.p.children(html.props.message),
        html.a.class('underline').attr('href', html.props.back).children('Back to issues'),
      ),
})
