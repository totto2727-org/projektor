import { Array, Schema, Struct } from 'effect'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes native HTML rendering and components here.
import { Html } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect supplies the native button in its Kit entry point.
import { Button } from 'effect/ui/kit'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { IssueSchema, StatusesSchema } from '#contracts/web-schemas/issues.ts'
import type { Issue } from '#contracts/web-schemas/issues.ts'
import { ReviewTargetsSummary } from '@/effect-ui/reviews/queue-ui.ts'
import { BOARD_COLUMNS } from '@/features/issues/components/board-utils.ts'
import { formatIssueRef } from '@/features/issues/lib/issue-ref.ts'

import { IssuePriority, UPDATE_PRIORITY_PATH, UPDATE_STATUS_PATH, WorkflowViewSchema } from './contract.ts'
import { issueHref } from './data.ts'
import { issueControl, issueSubmit } from './styles.ts'
import { workflowBucket } from './workflow.ts'

const workflowIssueKeys = [
  'id',
  'project_id',
  'project_key',
  'number',
  'title',
  'priority',
  'status_id',
  'status_key',
  'status_name',
  'status_category',
  'assignee_name',
  'reviewTargets',
] as const
const WorkflowRow = Schema.Struct({
  ...Struct.pick(IssueSchema.fields, workflowIssueKeys),
  canEdit: Schema.Boolean,
})
export const WorkflowRows = Schema.Array(WorkflowRow)
export const workflowRow = (issue: Issue, canEdit: boolean): typeof WorkflowRow.Type => ({
  ...Struct.pick(issue, workflowIssueKeys),
  canEdit,
})
const scopeFields = {
  view: WorkflowViewSchema,
  workspaceSlug: Schema.String,
  projectId: Schema.optional(Schema.String),
  statuses: StatusesSchema,
}
const WorkflowProps = Schema.Struct({ ...scopeFields, rows: WorkflowRows })
const MutationProps = Schema.Struct({
  ...scopeFields,
  issue: WorkflowRow,
  field: Schema.Literals(['priority', 'statusId']),
})

const WorkflowChange = Html.component({
  name: 'ProjektorWorkflowChange',
  props: MutationProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { field, issue, view, workspaceSlug, projectId, statuses } = html.props
    const priority = field === 'priority'
    const label = priority ? 'Priority' : 'Status'
    const selected = priority ? issue.priority : issue.status_id
    const options = priority ? IssuePriority.literals.map((name) => ({ id: name, name })) : statuses
    const choices = options.map(({ id, name }) =>
      html.option
        .key(id)
        .attr('value', id)
        .selected(id === selected)
        .children(name),
    )
    const empty = html.option.attr('value', '').children(`Choose ${label.toLowerCase()}`)
    const select = html.select
      .class(`${issueControl} max-w-full`)
      .attrs({ name: field, required: '' })
      .children(empty, choices)
    const identity = [
      html.input.attrs({ type: 'hidden', name: 'workspaceSlug', value: workspaceSlug }),
      html.input.attrs({ type: 'hidden', name: 'projectId', value: issue.project_id }),
      html.input.attrs({ type: 'hidden', name: 'issueId', value: issue.id }),
      html.input.attrs({ type: 'hidden', name: 'returnView', value: view }),
    ]
    const projectScope = isNonEmptyText(projectId)
      ? html.input.attrs({ type: 'hidden', name: 'returnScope', value: 'project' })
      : undefined
    const submit = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children(`Update ${label.toLowerCase()}`)
    return html.form
      .class('flex flex-wrap items-end gap-2')
      .attrs({
        action: priority ? UPDATE_PRIORITY_PATH : UPDATE_STATUS_PATH,
        method: 'post',
        'aria-label': `Update ${label.toLowerCase()} for ${issue.title}`,
      })
      .children(identity, projectScope, html.label.class('grid gap-1').children(label, select), submit)
  },
})

const Board = Html.component({
  name: 'ProjektorIssueBoard',
  props: WorkflowProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { props } = html
    const { rows, statuses, workspaceSlug } = props
    const columns = BOARD_COLUMNS.map(({ category, label }) => {
      const issues = rows.filter((issue) => workflowBucket(issue) === category)
      const entries = issues.map((issue) => {
        const reference = formatIssueRef(issue.project_key, issue.number)
        const link = html.a
          .class('block break-words font-medium underline')
          .attr('href', issueHref({ ...issue, workspaceSlug }))
          .children(`${reference} ${issue.title}`)
        const metadata = html.p
          .class('my-2 text-sm text-text-muted')
          .children(`${issue.priority} · ${issue.assignee_name ?? 'Unassigned'}`)
        const review = ReviewTargetsSummary(html, { key: issue.id, props: { ...issue, workspaceSlug } })
        const form =
          issue.canEdit && Array.isReadonlyArrayNonEmpty(statuses)
            ? WorkflowChange(html, { key: issue.id, props: { ...props, issue, field: 'statusId' } })
            : undefined
        return html.li
          .key(issue.id)
          .class('rounded-md border border-border bg-surface p-3')
          .children(link, review, metadata, form)
      })
      const heading = html.h2.class('font-semibold').children(`${label} (${issues.length})`)
      const content = Array.isReadonlyArrayNonEmpty(entries)
        ? html.ul.class('mt-3 grid gap-3').children(entries)
        : html.p.class('mt-3 text-text-muted').children('No issues')
      return html.section
        .key(category)
        .class('min-w-0 rounded-md border border-border p-3')
        .attr('aria-label', `${label} column`)
        .children(heading, content)
    })
    return html.div.class('grid items-start gap-3 md:grid-cols-2 xl:grid-cols-4').children(columns)
  },
})

const Backlog = Html.component({
  name: 'ProjektorIssueBacklog',
  props: WorkflowProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { props } = html
    const { rows, statuses, workspaceSlug } = props
    const issues = rows.filter((issue) => workflowBucket(issue) === 'backlog')
    if (Array.isReadonlyArrayEmpty(issues)) {
      return html.p.children('No backlog issues match these filters.')
    }
    const columns = ['Issue', 'Priority', 'Assignee', 'Status'].map((label) =>
      html.th.key(label).class('border-b border-border px-3 py-2 text-left').attr('scope', 'col').children(label),
    )
    const entries = issues.map((issue) => {
      const reference = formatIssueRef(issue.project_key, issue.number)
      const link = html.a
        .class('underline')
        .attr('href', issueHref({ ...issue, workspaceSlug }))
        .children(`${reference} ${issue.title}`)
      const review = ReviewTargetsSummary(html, { key: issue.id, props: { ...issue, workspaceSlug } })
      const priority = issue.canEdit
        ? WorkflowChange(html, { key: `priority-${issue.id}`, props: { ...props, issue, field: 'priority' } })
        : issue.priority
      const status =
        issue.canEdit && Array.isReadonlyArrayNonEmpty(statuses)
          ? WorkflowChange(html, { key: `status-${issue.id}`, props: { ...props, issue, field: 'statusId' } })
          : (issue.status_name ?? 'Backlog')
      return html.tr
        .key(issue.id)
        .class('border-b border-border')
        .children(
          html.th.class('min-w-36 px-3 py-2 text-left').attr('scope', 'row').children(link, review),
          html.td.class('min-w-36 px-3 py-2').children(priority),
          html.td.class('px-3 py-2').children(issue.assignee_name ?? 'Unassigned'),
          html.td.class('min-w-36 px-3 py-2').children(status),
        )
    })
    const caption = html.caption.class('sr-only').children('Backlog issues')
    const table = html.table
      .class('w-full border-collapse')
      .children(caption, html.thead.children(html.tr.children(columns)), html.tbody.children(entries))
    return html.div.class('max-w-full overflow-x-auto').children(table)
  },
})

export const IssueWorkflow = Html.component({
  name: 'ProjektorIssueWorkflow',
  props: WorkflowProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { props } = html
    return props.view === 'board' ? Board(html, { props }) : Backlog(html, { props })
  },
})
