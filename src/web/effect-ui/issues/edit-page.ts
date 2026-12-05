import { Schema } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Native Effect UI publishes its document head and HTML components here.
import { Html, HtmlHead } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect supplies the native button in its Kit entry point.
import { Button } from 'effect/ui/kit'

import { MAX_ISSUE_BODY_LENGTH, MAX_ISSUE_TITLE_LENGTH } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import { EDIT_ISSUE_PATH, EditIssueForm } from './contract.ts'
import { issueControl, issueSubmit } from './styles.ts'

const FormProps = Schema.Struct({
  draft: EditIssueForm,
  back: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
})
const titleId = 'issue-edit-title'
const bodyId = 'issue-edit-description'
const errorId = 'issue-edit-error'

export const IssueContentForm = Html.component({
  name: 'ProjektorIssueContentForm',
  props: FormProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { draft, back, error } = html.props
    const identity = [
      html.input.attrs({ type: 'hidden', name: 'workspaceSlug', value: draft.workspaceSlug }),
      html.input.attrs({ type: 'hidden', name: 'projectId', value: draft.projectId }),
      html.input.attrs({ type: 'hidden', name: 'issueId', value: draft.issueId }),
    ]
    const status = isNonEmptyText(error) ? html.p.attrs({ id: errorId, role: 'alert' }).children(error) : undefined
    const nameLabel = html.label.attr('for', titleId).children('Title')
    const title = html.input
      .class(issueControl)
      .attrs({ id: titleId, name: 'title', required: '', maxlength: `${MAX_ISSUE_TITLE_LENGTH}` })
      .value(draft.title)
    const descriptionLabel = html.label.attr('for', bodyId).children('Description (Markdown)')
    const body = html.textarea
      .class(issueControl)
      .attrs({ id: bodyId, name: 'body', rows: '8', maxlength: `${MAX_ISSUE_BODY_LENGTH}` })
      .value(draft.body)
    const submit = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children('Save changes')
    const cancel = isNonEmptyText(back)
      ? html.a.class('underline').attr('href', back).children('Cancel and return to issue')
      : undefined
    const actions = html.div.class('flex flex-wrap items-center gap-4').children(submit, cancel)
    return html.form
      .class('grid gap-3')
      .attrs({
        method: 'post',
        action: EDIT_ISSUE_PATH,
        'aria-label': 'Edit issue title and description',
        'aria-describedby': isNonEmptyText(error) ? errorId : undefined,
      })
      .children(identity, status, nameLabel, title, descriptionLabel, body, actions)
  },
})

export const IssueEditFailurePage = Html.component({
  name: 'ProjektorIssueEditFailurePage',
  props: FormProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title('Issue edit not saved · Projektor'), HtmlHead.lang('en')],
  view: (html) =>
    html.main
      .class('page-container max-w-4xl space-y-4')
      .attr('id', 'main-content')
      .children(
        html.h1.class('text-2xl font-bold').children('Issue edit not saved'),
        IssueContentForm(html, { props: html.props }),
      ),
})
