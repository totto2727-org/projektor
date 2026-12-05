/* oxlint-disable unicorn/max-nested-calls -- The native HTML builder mirrors the semantic element tree for forms and tables. */
import { Array, DateTime, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { formatUtcDatePrefix, MILLISECONDS_PER_SECOND } from '#contracts/time.ts'
import { SprintSchema } from '#contracts/web-schemas/planning.ts'
import { SprintListModeSchema } from '@/features/planning/input-schemas.ts'

import {
  CREATE_SPRINT,
  DELETE_SPRINT,
  EDIT_SPRINT,
  MAX_SPRINT_GOAL_LENGTH,
  MAX_SPRINT_NAME_LENGTH,
  MOVE_SPRINT_ISSUES,
  PlanningScopeSchema,
  planningHref,
  SET_SPRINT_STATUS,
  SPRINTS,
} from './contract.ts'
import { PlanningNavigation, ProjectFrame } from './navigation.ts'

const fieldClass = 'w-full rounded-md border border-border bg-surface px-3 py-2'
const controlClass = 'rounded-md border border-border px-3 py-2 font-medium'
const panelClass = 'rounded-md border border-border p-4'
const utcDate = (seconds: number | null | undefined): string =>
  Predicate.isNullish(seconds) ? '' : formatUtcDatePrefix(DateTime.makeUnsafe(seconds * MILLISECONDS_PER_SECOND))

const SprintEditor = Html.component({
  name: 'ProjektorSprintEditor',
  props: Schema.Struct({ target: PlanningScopeSchema, sprint: Schema.optional(SprintSchema) }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { target, sprint } = html.props
    const title = sprint ? 'Edit sprint' : 'New sprint'
    const id = sprint ? 'edit-sprint' : 'new-sprint'
    return html.details.class(panelClass).children(
      html.summary.attr('id', id).class('cursor-pointer font-medium').children(title),
      html.form
        .attr('method', 'post')
        .attr('aria-labelledby', id)
        .attr('action', planningHref(sprint ? EDIT_SPRINT : CREATE_SPRINT, target))
        .class('mt-3 grid max-w-xl gap-3')
        .children(
          html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').value(target.workspaceSlug),
          html.input.attr('type', 'hidden').attr('name', 'projectId').value(target.projectId),
          sprint ? html.input.attr('type', 'hidden').attr('name', 'sprintId').value(sprint.id) : undefined,
          html.label.children(
            'Name (required)',
            html.input
              .class(fieldClass)
              .attr('name', 'name')
              .attr('required', '')
              .attr('maxlength', String(MAX_SPRINT_NAME_LENGTH))
              .value(sprint?.name ?? ''),
          ),
          html.label.children(
            'Goal',
            html.textarea
              .class(fieldClass)
              .attr('name', 'goal')
              .attr('maxlength', String(MAX_SPRINT_GOAL_LENGTH))
              .value(sprint?.goal ?? ''),
          ),
          html.fieldset
            .class('grid gap-3 sm:grid-cols-2')
            .children(
              html.legend.children('Dates (UTC)'),
              html.label.children(
                'Start date',
                html.input
                  .class(fieldClass)
                  .attr('name', 'start')
                  .attr('type', 'date')
                  .value(utcDate(sprint?.startDate)),
              ),
              html.label.children(
                'End date',
                html.input.class(fieldClass).attr('name', 'end').attr('type', 'date').value(utcDate(sprint?.endDate)),
              ),
            ),
          Button(html, { props: { type: 'submit' } })
            .class(controlClass)
            .children(sprint ? 'Save sprint' : 'Create sprint'),
        ),
    )
  },
})

const SprintStateForms = Html.component({
  name: 'ProjektorSprintStateForms',
  props: Schema.Struct({ target: PlanningScopeSchema, sprint: SprintSchema }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { sprint, target } = html.props
    const hidden = (): ReturnType<typeof html.input.value>[] => [
      html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').value(target.workspaceSlug),
      html.input.attr('type', 'hidden').attr('name', 'projectId').value(target.projectId),
      html.input.attr('type', 'hidden').attr('name', 'sprintId').value(sprint.id),
    ]
    const available = [
      { value: 'planned', label: 'Plan sprint' },
      { value: 'active', label: 'Start sprint' },
      { value: 'completed', label: 'Complete sprint' },
    ].filter(({ value }) => value !== sprint.status)
    return html.div.class('grid gap-3').children(
      html.form
        .attr('method', 'post')
        .attr('action', planningHref(SET_SPRINT_STATUS, target))
        .attr('aria-label', 'Change sprint status')
        .class('flex flex-wrap gap-2')
        .children(
          hidden(),
          available.map(({ value, label }) =>
            Button(html, { props: { type: 'submit' } })
              .key(value)
              .attr('name', 'status')
              .attr('value', value)
              .class(controlClass)
              .children(label),
          ),
        ),
      html.details.class(panelClass).children(
        html.summary.class('cursor-pointer font-medium').children('Delete sprint'),
        html.form
          .attr('method', 'post')
          .attr('action', planningHref(DELETE_SPRINT, target))
          .attr('aria-label', 'Delete sprint')
          .class('mt-3 grid gap-2')
          .children(
            hidden(),
            html.p.children(
              'Deleting this sprint removes it from planning. Its issues remain in the project without a sprint.',
            ),
            html.label
              .class('flex gap-2')
              .children(
                html.input.attr('type', 'checkbox').attr('name', 'confirm').attr('value', 'yes').attr('required', ''),
                'I understand and want to delete this sprint.',
              ),
            Button(html, { props: { type: 'submit' } })
              .class(controlClass)
              .children('Delete sprint'),
          ),
      ),
    )
  },
})

const SprintIssue = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  href: Schema.String,
  status: Schema.String,
})
const SprintIssues = Html.component({
  name: 'ProjektorSprintIssues',
  props: Schema.Struct({
    target: PlanningScopeSchema,
    sprint: SprintSchema,
    issues: Schema.Array(SprintIssue),
    destinations: Schema.Array(SprintSchema),
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { target, sprint, issues, destinations } = html.props
    const movable = Array.isReadonlyArrayNonEmpty(destinations)
    const list = html.ul.class('grid gap-2').children(
      issues.map(({ id, href, title, status }) =>
        html.li
          .key(id)
          .class('flex flex-wrap items-center gap-2')
          .children(
            movable
              ? html.label
                  .class('inline-flex gap-2')
                  .children(
                    html.input.attr('type', 'checkbox').attr('name', 'issueIds').attr('value', id),
                    html.span.class('sr-only').children(`Select ${title}`),
                  )
              : undefined,
            html.a.attr('href', href).children(title),
            html.span.class('text-sm text-text-muted').children(status),
          ),
      ),
    )
    if (!movable) {
      return list
    }
    return html.form
      .attr('method', 'post')
      .attr('action', planningHref(MOVE_SPRINT_ISSUES, target))
      .attr('aria-label', 'Move issues to another sprint')
      .class('grid gap-3')
      .children(
        html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').value(target.workspaceSlug),
        html.input.attr('type', 'hidden').attr('name', 'projectId').value(target.projectId),
        html.input.attr('type', 'hidden').attr('name', 'sprintId').value(sprint.id),
        list,
        html.label.children(
          'Move selected issues to',
          html.select
            .class(fieldClass)
            .attr('name', 'targetId')
            .attr('required', '')
            .children(
              html.option.attr('value', '').children('Choose a sprint'),
              destinations.map(({ id, name }) => html.option.key(id).attr('value', id).children(name)),
            ),
        ),
        Button(html, { props: { type: 'submit' } })
          .class(controlClass)
          .children('Move selected issues'),
      )
  },
})

export const SprintsPageProps = Schema.Struct({
  ...ProjectFrame.fields,
  canWrite: Schema.Boolean,
  mode: SprintListModeSchema,
  sprints: Schema.Array(SprintSchema),
  sprint: Schema.optional(SprintSchema),
  issues: Schema.Array(SprintIssue),
  destinations: Schema.Array(SprintSchema),
  next: Schema.optional(Schema.String),
})
export const SprintsPage = Html.component({
  name: 'ProjektorSprints',
  props: SprintsPageProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`Sprints · ${props.projectName} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { target, projectHref, projectName, canWrite, mode, sprints, sprint, issues, destinations, next } = html.props
    return html.main.class('page-container grid gap-4').children(
      PlanningNavigation(html, { props: { target, projectHref, projectName, page: SPRINTS } }),
      html.h1.class('text-2xl font-bold').children('Sprints'),
      canWrite ? SprintEditor(html, { key: 'create', props: { target } }) : undefined,
      html.nav
        .attr('aria-label', 'Sprint views')
        .class('flex flex-wrap gap-3')
        .children(
          SprintListModeSchema.literals.map((status) =>
            html.a
              .key(status)
              .class('capitalize')
              .attr('href', planningHref(SPRINTS, target, { status }))
              .attr('aria-current', status === mode ? 'page' : undefined)
              .children(status),
          ),
        ),
      sprints.length
        ? html.ul.class('grid gap-2').children(
            sprints.map((item) =>
              html.li
                .key(item.id)
                .class(panelClass)
                .children(
                  html.a
                    .attr('href', planningHref(SPRINTS, target, { status: mode, sprintId: item.id }))
                    .attr('aria-current', item.id === sprint?.id ? 'true' : undefined)
                    .class('font-medium')
                    .children(item.name),
                  html.p
                    .class('text-sm text-text-muted')
                    .children(
                      `${item.status} · ${utcDate(item.startDate) || 'No start date'} to ${utcDate(item.endDate) || 'No end date'}`,
                    ),
                  isNonEmptyText(item.goal) ? html.p.children(item.goal) : undefined,
                ),
            ),
          )
        : html.p.children('No sprints in this view.'),
      sprint
        ? html.section
            .class('grid gap-3')
            .children(
              html.h2.class('text-xl font-semibold').children(sprint.name),
              canWrite
                ? [
                    SprintEditor(html, { key: 'edit', props: { target, sprint } }),
                    SprintStateForms(html, { props: { target, sprint } }),
                  ]
                : undefined,
              html.h3.class('font-semibold').children('Sprint issues'),
              issues.length
                ? SprintIssues(html, { props: { target, sprint, issues, destinations } })
                : html.p.children('No issues in this sprint.'),
              isNonEmptyText(next) ? html.a.attr('href', next).children('Next issue page') : undefined,
            )
        : undefined,
    )
  },
})
