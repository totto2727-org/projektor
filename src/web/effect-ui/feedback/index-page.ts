import { Array, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'

import {
  FeedbackIndexProps,
  FeedbackProjectSchema,
  NO_SUBMISSIONS,
  PAGE_LAYOUT,
  feedbackHref,
  sourcePath,
} from './contract.ts'
import { CreateSourceForm } from './source-page.ts'

export const FeedbackIndexPage = Html.component({
  name: 'ProjektorFeedbackIndex',
  props: FeedbackIndexProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title('Feedback · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const { project, sources, summaries, canManage } = html.props
    const cards = sources.map((source) => {
      const total = summaries.find((summary) => summary.sourceId === source.id)?.totalCount ?? NO_SUBMISSIONS
      const label = html.a
        .class('underline')
        .attr('href', feedbackHref(project, sourcePath(source.id)))
        .children(source.name)
      const availability = source.isActive ? 'Active' : 'Paused'
      const state = Predicate.isNotNullish(source.revokedAt) ? 'Revoked' : availability
      return html.li
        .key(source.id)
        .class('space-y-2 rounded-md border border-border p-4')
        .children(
          html.h2.class('text-lg font-semibold').children(label),
          isNonEmptyText(source.description) ? html.p.children(source.description) : undefined,
          html.p.class('text-sm text-text-muted').children(`${state} · ${total} submissions`),
        )
    })
    return html.main
      .class(PAGE_LAYOUT)
      .children(
        html.h1.class('text-2xl font-bold').children('Feedback'),
        html.p.children('Choose a feedback source to review submissions for this project.'),
        canManage ? CreateSourceForm(html, { props: project }) : undefined,
        Array.isReadonlyArrayNonEmpty(cards)
          ? html.ul.class('grid gap-3 sm:grid-cols-2').children(cards)
          : html.p.children('No feedback sources yet.'),
      )
  },
})

const ProjectChoice = Schema.Struct({
  ...FeedbackProjectSchema.fields,
  name: Schema.String,
  workspaceName: Schema.String,
})

export const PickFeedbackProject = Html.component({
  name: 'ProjektorPickFeedbackProject',
  props: Schema.Struct({ projects: Schema.Array(ProjectChoice) }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title('Feedback · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const choices = html.props.projects.map((project) =>
      html.li
        .key(project.projectId)
        .children(
          html.a
            .class('underline')
            .attr('href', feedbackHref(project))
            .children(`${project.workspaceName} / ${project.name}`),
        ),
    )
    return html.main
      .class(PAGE_LAYOUT)
      .children(
        html.h1.class('text-2xl font-bold').children('Feedback'),
        Array.isReadonlyArrayNonEmpty(choices)
          ? html.section.children(
              html.h2.children('Select a project'),
              html.ul.class('list-disc space-y-1 pl-5').children(choices),
            )
          : html.p.children(
              'No projects available for feedback review. A workspace owner or admin can access feedback.',
            ),
      )
  },
})

export const FeedbackProblem = Html.component({
  name: 'ProjektorFeedbackProblem',
  props: Schema.Struct({ message: Schema.String }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title('Feedback request not completed · Projektor'), HtmlHead.lang('en')],
  view: (html) =>
    html.main
      .class(PAGE_LAYOUT)
      .children(
        html.h1.class('text-2xl font-bold').children('Feedback request not completed'),
        html.p.children(html.props.message),
        html.a.attr('href', '/feedback').class('underline').children('Back to Feedback'),
      ),
})
