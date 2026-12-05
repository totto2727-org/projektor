import { Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { MAX_SOURCE_DESCRIPTION_LENGTH, MAX_SOURCE_NAME_LENGTH } from '#contracts/feedback-limits.ts'
import { FeedbackSource } from '#contracts/feedback-results.ts'

import {
  FEEDBACK_CREATE_SOURCE_PATH,
  FeedbackProjectSchema,
  OUTLINE_CONTROL,
  PAGE_LAYOUT,
  feedbackHref,
  sourcePath,
} from './contract.ts'

const CONTROL = 'rounded-md border border-border px-3 py-2'

export const CreateSourceForm = Html.component({
  name: 'ProjektorCreateFeedbackSource',
  props: FeedbackProjectSchema,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const name = html.input
      .attr('id', 'source-name')
      .attr('name', 'name')
      .attr('required', '')
      .attr('maxlength', `${MAX_SOURCE_NAME_LENGTH}`)
      .class(CONTROL)
    const description = html.textarea
      .attr('id', 'source-description')
      .attr('name', 'description')
      .attr('maxlength', `${MAX_SOURCE_DESCRIPTION_LENGTH}`)
      .class(CONTROL)
    const origins = html.textarea
      .attr('id', 'source-origins')
      .attr('name', 'origins')
      .attr('aria-describedby', 'origins-help')
      .class(CONTROL)
    const submit = Button(html, { props: { type: 'submit' } })
      .class(OUTLINE_CONTROL)
      .children('Create source')
    const form = html.form
      .attr('method', 'post')
      .attr('action', feedbackHref(html.props, FEEDBACK_CREATE_SOURCE_PATH))
      .class('grid gap-2')
      .children(
        html.label.attr('for', 'source-name').children('Source name (required)'),
        name,
        html.label.attr('for', 'source-description').children('Description'),
        description,
        html.label.attr('for', 'source-origins').children('Allowed origins'),
        origins,
        html.p
          .attr('id', 'origins-help')
          .class('text-sm text-text-muted')
          .children('Enter allowed origins separated by newlines or commas. Leave blank to allow all origins.'),
        submit,
      )
    return html.details
      .class('space-y-3')
      .children(html.summary.class('cursor-pointer font-semibold').children('New feedback source'), form)
  },
})

const TokenForm = Html.component({
  name: 'ProjektorFeedbackTokenForm',
  props: Schema.Struct({
    action: Schema.String,
    operation: Schema.Literals(['rotate', 'revoke']),
    verb: Schema.String,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { action, operation, verb } = html.props
    const confirmation = html.input
      .attr('type', 'checkbox')
      .attr('name', 'confirmed')
      .attr('value', 'yes')
      .attr('required', '')
    const confirm = html.label
      .class('flex items-start gap-2')
      .children(
        confirmation,
        `I understand this will ${operation === 'revoke' ? 'permanently revoke this source' : 'disable the current token'}.`,
      )
    const submit = Button(html, { props: { type: 'submit' } })
      .attr('name', 'operation')
      .attr('value', operation)
      .class(OUTLINE_CONTROL)
      .children(verb)
    return html.form.attr('method', 'post').attr('action', action).class('grid gap-2').children(confirm, submit)
  },
})

export const ManageSource = Html.component({
  name: 'ProjektorManageFeedbackSource',
  props: Schema.Struct({ project: FeedbackProjectSchema, source: FeedbackSource }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { project, source } = html.props
    if (Predicate.isNotNullish(source.revokedAt)) {
      return html.p.class('text-sm text-text-muted').children('This feedback source is revoked.')
    }
    const action = feedbackHref(project, `${sourcePath(source.id)}/manage`)
    const toggle = Button(html, { props: { type: 'submit' } })
      .attr('name', 'operation')
      .attr('value', source.isActive ? 'pause' : 'resume')
      .class(OUTLINE_CONTROL)
      .children(source.isActive ? 'Pause source' : 'Resume source')
    const activeForm = html.form.attr('method', 'post').attr('action', action).children(toggle)
    const rotate = TokenForm(html, { key: 'rotate', props: { action, operation: 'rotate', verb: 'Rotate token' } })
    const revoke = TokenForm(html, { key: 'revoke', props: { action, operation: 'revoke', verb: 'Revoke source' } })
    return html.details
      .class('space-y-3')
      .children(
        html.summary.class('cursor-pointer font-semibold').children('Manage source'),
        html.p.children(source.isActive ? 'This source accepts submissions.' : 'This source is paused.'),
        activeForm,
        rotate,
        revoke,
      )
  },
})

export const SourceToken = Html.component({
  name: 'ProjektorFeedbackSourceToken',
  props: Schema.Struct({ title: Schema.String, token: Schema.String, sourceHref: Schema.String }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props }) => [
    Head.title(`${props.title} · Projektor`),
    HtmlHead.lang('en'),
    HtmlHead.meta({ name: 'robots', content: 'noindex' }),
  ],
  view: (html) =>
    html.main
      .class(PAGE_LAYOUT)
      .children(
        html.h1.class('text-2xl font-bold').children(html.props.title),
        html.p.children('Copy this submission token now. It is not shown again after leaving this page.'),
        html.pre
          .class('whitespace-pre-wrap break-all rounded-md border border-border p-3')
          .children(html.code.children(html.props.token)),
        html.a.class('underline').attr('href', html.props.sourceHref).children('Open feedback source'),
      ),
})
