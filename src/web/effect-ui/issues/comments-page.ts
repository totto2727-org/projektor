import { Array, Schema } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes native HTML views and document head helpers here.
import { Html, HtmlHead } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Use a native Kit button for no-JavaScript submission.
import { Button } from 'effect/ui/kit'

import { MAX_ISSUE_COMMENT_LENGTH } from '#contracts/issue-limits.ts'
import { CommentsSchema } from '#contracts/web-schemas/issues.ts'

import {
  CommentAccess,
  CommentDraft,
  CommentTarget,
  DELETE_COMMENT_PATH,
  EDIT_COMMENT_PATH,
  issueCommentsAnchor,
} from './comments-contract.ts'
import { issueControl, issueSubmit } from './styles.ts'

export const commentBodySlot = (index: number): string => `projektor-markdown-comment-${index}`
const CommentEditForm = Html.component({
  name: 'ProjektorCommentEditForm',
  props: CommentDraft,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, issueId, commentId, body } = html.props
    const identity = Object.entries({ workspaceSlug, projectId, issueId, commentId }).map(([name, value]) =>
      html.input.key(name).attrs({ type: 'hidden', name, value }),
    )
    const input = html.textarea
      .class(issueControl)
      .attrs({ name: 'body', rows: '4', maxlength: `${MAX_ISSUE_COMMENT_LENGTH}`, required: '' })
      .value(body)
    return html.form
      .class('grid gap-2')
      .attrs({ method: 'post', action: EDIT_COMMENT_PATH, 'aria-label': 'Edit comment' })
      .children(
        identity,
        html.label.class('grid gap-1').children('Comment text', input),
        Button(html, { props: { type: 'submit' } })
          .class(`${issueSubmit} justify-self-start`)
          .children('Save comment'),
      )
  },
})

const CommentDeleteForm = Html.component({
  name: 'ProjektorCommentDeleteForm',
  props: CommentTarget,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const identity = Object.entries(html.props).map(([name, value]) =>
      html.input.key(name).attrs({ type: 'hidden', name, value }),
    )
    return html.form
      .class('grid gap-2')
      .attrs({ method: 'post', action: DELETE_COMMENT_PATH, 'aria-label': 'Confirm comment deletion' })
      .children(
        identity,
        html.p.children('Delete this comment permanently?'),
        Button(html, { props: { type: 'submit' } })
          .class(`${issueSubmit} justify-self-start`)
          .children('Delete permanently'),
      )
  },
})

const IssueCommentControls = Html.component({
  name: 'ProjektorIssueCommentControls',
  props: Schema.Struct({ target: CommentDraft, ownComment: Schema.Boolean, mayModerate: Schema.Boolean }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { target, ownComment, mayModerate } = html.props
    const { workspaceSlug, projectId, issueId, commentId } = target
    const edit = ownComment
      ? html.details
          .class('space-y-2')
          .children(
            html.summary.class('cursor-pointer underline').children('Edit comment'),
            CommentEditForm(html, { props: target }),
          )
      : undefined
    const remove =
      ownComment || mayModerate
        ? html.details
            .class('space-y-2')
            .children(
              html.summary.class('cursor-pointer underline').children('Delete comment'),
              CommentDeleteForm(html, { props: { workspaceSlug, projectId, issueId, commentId } }),
            )
        : undefined
    return html.div.class('grid gap-2').children(edit, remove)
  },
})

export const IssueDiscussion = Html.component({
  name: 'ProjektorIssueDiscussion',
  props: Schema.Struct({
    workspaceSlug: Schema.String,
    projectId: Schema.String,
    issueId: Schema.String,
    comments: CommentsSchema,
    access: CommentAccess,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, issueId, comments, access } = html.props
    const ownIds = new Set(access.ownIds)
    const heading = html.h2.class('text-lg font-semibold').children('Comments')
    const entries = comments.map((comment, index) => {
      const ownComment = ownIds.has(comment.id)
      const controls =
        ownComment || access.mayModerate
          ? IssueCommentControls(html, {
              key: comment.id,
              props: {
                target: { workspaceSlug, projectId, issueId, commentId: comment.id, body: comment.body },
                ownComment,
                mayModerate: access.mayModerate,
              },
            })
          : undefined
      const author = html.p.class('font-semibold').children(comment.author_name)
      const body = html.div.attr('id', commentBodySlot(index)).children()
      return html.li.key(comment.id).class('rounded-md border border-border p-3').children(author, body, controls)
    })
    const conversation = Array.isReadonlyArrayNonEmpty(entries)
      ? html.ol.class('grid gap-3').children(entries)
      : html.p.children('No comments yet.')
    return html.section.class('space-y-3').attr('id', issueCommentsAnchor).children(heading, conversation)
  },
})

export const IssueCommentFailurePage = Html.component({
  name: 'ProjektorIssueCommentFailurePage',
  props: Schema.Struct({ message: Schema.String, back: Schema.String, draft: Schema.optional(CommentDraft) }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title('Comment not changed · Projektor'), HtmlHead.lang('en')],
  view: (html) =>
    html.main
      .class('page-container space-y-4')
      .children(
        html.h1.class('text-2xl font-bold').children('Comment not changed'),
        html.p.attr('role', 'alert').children(html.props.message),
        html.props.draft ? CommentEditForm(html, { props: html.props.draft }) : undefined,
        html.a.class('underline').attr('href', html.props.back).children('Return to comments'),
      ),
})
