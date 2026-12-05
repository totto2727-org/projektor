/* oxlint-disable unicorn/max-nested-calls -- The native HTML builder mirrors the semantic element tree for forms and tables. */
import { Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { MAX_ISSUE_BODY_LENGTH, MAX_ISSUE_TITLE_LENGTH } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { StatusesSchema } from '#contracts/web-schemas/issues.ts'

import { CREATE_EPIC, EPICS, EpicPriorities, PlanningScopeSchema, planningHref } from './contract.ts'
import { PlanningNavigation, ProjectFrame } from './navigation.ts'

const field = 'w-full rounded-md border border-border bg-surface px-3 py-2'
const control = 'rounded-md border border-border px-3 py-2 font-medium'

const EpicForm = Html.component({
  name: 'ProjektorEpicForm',
  props: PlanningScopeSchema,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const target = html.props
    return html.details.class('rounded-md border border-border p-4').children(
      html.summary.attr('id', 'new-epic').class('cursor-pointer font-medium').children('New epic'),
      html.form
        .attr('method', 'post')
        .attr('action', planningHref(CREATE_EPIC, target))
        .attr('aria-labelledby', 'new-epic')
        .class('mt-3 grid max-w-xl gap-3')
        .children(
          html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').value(target.workspaceSlug),
          html.input.attr('type', 'hidden').attr('name', 'projectId').value(target.projectId),
          html.label.children(
            'Title (required)',
            html.input
              .class(field)
              .attr('name', 'title')
              .attr('required', '')
              .attr('maxlength', String(MAX_ISSUE_TITLE_LENGTH)),
          ),
          html.label.children(
            'Description (Markdown)',
            html.textarea
              .class(field)
              .attr('name', 'body')
              .attr('rows', '5')
              .attr('maxlength', String(MAX_ISSUE_BODY_LENGTH)),
          ),
          Button(html, { props: { type: 'submit' } })
            .class(control)
            .children('Create epic'),
        ),
    )
  },
})

const EpicRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  href: Schema.String,
  status: Schema.String,
  priority: Schema.String,
  progress: Schema.String,
})
export const EpicsPageProps = Schema.Struct({
  ...ProjectFrame.fields,
  available: Schema.Boolean,
  canWrite: Schema.Boolean,
  issues: Schema.Array(EpicRow),
  statuses: StatusesSchema,
  status: Schema.String,
  priority: Schema.String,
  next: Schema.optional(Schema.String),
})
export const EpicsPage = Html.component({
  name: 'ProjektorEpics',
  props: EpicsPageProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`Epics · ${props.projectName} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { target, projectHref, projectName, available, canWrite, issues, statuses, status, priority, next } =
      html.props
    const filters = html.form
      .attr('method', 'get')
      .attr('action', EPICS)
      .attr('aria-label', 'Filter epics')
      .class('flex flex-wrap items-end gap-3')
      .children(
        html.input.attr('type', 'hidden').attr('name', 'workspace').value(target.workspaceSlug),
        html.input.attr('type', 'hidden').attr('name', 'projectId').value(target.projectId),
        html.label.children(
          'Status',
          html.select
            .class(field)
            .attr('name', 'statusId')
            .children(
              html.option.attr('value', '').children('All statuses'),
              statuses.map(({ id, name }) =>
                html.option
                  .key(id)
                  .attr('value', id)
                  .selected(status === id)
                  .children(name),
              ),
            ),
        ),
        html.label.children(
          'Priority',
          html.select
            .class(field)
            .attr('name', 'priority')
            .children(
              html.option.attr('value', '').children('All priorities'),
              EpicPriorities.literals.map((value) =>
                html.option
                  .key(value)
                  .attr('value', value)
                  .selected(priority === value)
                  .children(value),
              ),
            ),
        ),
        Button(html, { props: { type: 'submit' } })
          .class(control)
          .children('Apply filters'),
      )
    const table = html.div
      .class('overflow-x-auto')
      .children(
        html.table
          .class('w-full text-left')
          .children(
            html.caption.class('sr-only').children('Epics and child issue progress'),
            html.thead.children(
              html.tr.children(
                ['Epic', 'Status', 'Priority', 'Child issues'].map((name) =>
                  html.th.key(name).attr('scope', 'col').class('border-b border-border p-2').children(name),
                ),
              ),
            ),
            html.tbody.children(
              issues.map((issue) =>
                html.tr
                  .key(issue.id)
                  .children(
                    html.th
                      .attr('scope', 'row')
                      .class('border-b border-border p-2')
                      .children(html.a.attr('href', issue.href).children(issue.title)),
                    html.td.class('border-b border-border p-2').children(issue.status),
                    html.td.class('border-b border-border p-2 capitalize').children(issue.priority),
                    html.td.class('border-b border-border p-2').children(issue.progress),
                  ),
              ),
            ),
          ),
      )
    const results = issues.length ? table : html.p.children('No epics match this view.')
    return html.main
      .class('page-container grid gap-4')
      .children(
        PlanningNavigation(html, { props: { target, projectHref, projectName, page: EPICS } }),
        html.h1.class('text-2xl font-bold').children('Epics'),
        available && canWrite ? EpicForm(html, { props: target }) : undefined,
        available ? filters : undefined,
        available ? results : html.p.children('This workspace does not have an epic issue type.'),
        isNonEmptyText(next) ? html.a.attr('href', next).children('Next epic page') : undefined,
      )
  },
})
