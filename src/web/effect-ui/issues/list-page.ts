import { Array, Predicate, Schema, Struct } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Native Effect UI SSR is published separately from host-neutral UI.
import { Html, HtmlHead } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect supplies the native button in its Kit entry point.
import { Button } from 'effect/ui/kit'

import { MAX_ISSUE_BODY_LENGTH, MAX_ISSUE_TITLE_LENGTH } from '#contracts/issue-limits.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { ReviewTargetSchema } from '#contracts/review-targets.ts'
import { IssueSchema, StatusesSchema } from '#contracts/web-schemas/issues.ts'
import { ProjectCatalogSchema, WorkspaceMembershipSchema } from '#core/web/scope.ts'
import {
  ReviewQueueNavigation,
  ReviewQueuePagination,
  ReviewQueueProps,
  ReviewTargetsSummary,
} from '@/effect-ui/reviews/queue-ui.ts'
import { formatIssueRef } from '@/features/issues/lib/issue-ref.ts'

import { CREATE_ISSUE_PATH, IssuePriority, IssueViewSchema, ISSUES_PATH, MY_ISSUES_PATH } from './contract.ts'
import { issueHref, issuesHref } from './data.ts'
import { issueControl, issueSubmit } from './styles.ts'
import { IssueWorkflow, WorkflowRows } from './workflow-page.ts'
import { workflowLocation, WorkflowSort, workflowSortOptions } from './workflow.ts'

const ListRow = Schema.Struct({
  ...Struct.pick(IssueSchema.fields, ['id', 'number', 'title', 'project_key', 'priority', 'status_name']),
  workspaceSlug: Schema.String,
  reviewTargets: Schema.optionalKey(Schema.Array(ReviewTargetSchema)),
})
const ListProps = Schema.Struct({
  brandName: Schema.String,
  title: Schema.String,
  current: Schema.Literals(['assigned', 'workspace']),
  view: IssueViewSchema,
  views: Schema.Array(Schema.Struct({ view: IssueViewSchema, href: Schema.String })),
  sort: WorkflowSort,
  workflowRows: WorkflowRows,
  workspaces: Schema.Array(WorkspaceMembershipSchema),
  workspaceSlug: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  projectChoices: Schema.optional(ProjectCatalogSchema),
  projects: ProjectCatalogSchema,
  canCreate: Schema.Boolean,
  issues: Schema.Array(ListRow),
  statuses: StatusesSchema,
  status: Schema.optional(Schema.String),
  priority: Schema.optional(Schema.String),
  next: Schema.optionalKey(Schema.String),
  reviewQueue: Schema.optional(ReviewQueueProps),
})
export type IssueListProps = typeof ListProps.Type

const viewName = { list: 'List', board: 'Board', backlog: 'Backlog' }

const IssueNavigation = Html.component({
  name: 'ProjektorIssueNavigation',
  props: Schema.Struct({ workspaceSlug: Schema.optional(Schema.String), current: ListProps.fields.current }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, current } = html.props
    return html.nav
      .class('mb-5 flex flex-wrap gap-4')
      .attr('aria-label', 'Issue navigation')
      .children(
        html.a
          .attr('href', isNonEmptyText(workspaceSlug) ? issuesHref(workspaceSlug) : ISSUES_PATH)
          .attr('aria-current', current === 'workspace' ? 'page' : undefined)
          .children('Issues'),
        html.a
          .attr('href', MY_ISSUES_PATH)
          .attr('aria-current', current === 'assigned' ? 'page' : undefined)
          .children('My Issues'),
      )
  },
})

const IssueTable = Html.component({
  name: 'ProjektorIssueTable',
  props: Schema.Struct({ title: Schema.String, issues: Schema.Array(ListRow) }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const headings = ['Reference', 'Title', 'Priority', 'Status'].map((name) =>
      html.th.key(name).attr('scope', 'col').class('border-b border-border px-3 py-2 text-left').children(name),
    )
    const rows = html.props.issues.map((issue) => {
      const reference = formatIssueRef(issue.project_key, issue.number)
      const href = issueHref(issue)
      const title = html.a.class('underline').attr('href', href).children(issue.title)
      const review = ReviewTargetsSummary(html, {
        key: `${issue.workspaceSlug}:${issue.id}`,
        props: { ...issue, reviewTargets: issue.reviewTargets ?? [] },
      })
      return html.tr
        .key(`${issue.workspaceSlug}:${issue.id}`)
        .class('border-b border-border')
        .children(
          html.td.class('whitespace-nowrap px-3 py-2').children(reference),
          html.td.class('break-words px-3 py-2').children(title, review),
          html.td.class('px-3 py-2 capitalize').children(issue.priority),
          html.td.class('px-3 py-2').children(issue.status_name ?? 'No status'),
        )
    })
    const caption = html.caption.class('sr-only').children(html.props.title)
    const header = html.tr.children(headings)
    const table = html.table
      .class('w-full border-collapse')
      .children(caption, html.thead.children(header), html.tbody.children(rows))
    return html.div.class('max-w-full overflow-x-auto').children(table)
  },
})

const FilterOptions = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))
const IssueFilter = Html.component({
  name: 'ProjektorIssueFilter',
  props: Schema.Struct({
    name: Schema.String,
    label: Schema.String,
    all: Schema.String,
    current: Schema.optional(Schema.String),
    options: FilterOptions,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { name, label, all, current, options } = html.props
    const choices = options.map((entry) =>
      html.option
        .key(entry.id)
        .attr('value', entry.id)
        .selected(current === entry.id)
        .children(entry.name),
    )
    const allOptions = html.option.attr('value', '').children(all)
    const field = html.select
      .class(issueControl)
      .attr('name', name)
      .children(isNonEmptyText(all) ? allOptions : undefined, choices)
    return html.label.class('grid gap-1').children(label, field)
  },
})

const IssueFilters = Html.component({
  name: 'ProjektorIssueFilters',
  props: ListProps.mapFields(
    Struct.pick([
      'workspaceSlug',
      'projectId',
      'projects',
      'statuses',
      'status',
      'priority',
      'view',
      'sort',
      'reviewQueue',
    ]),
  ),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, projects, statuses, status, priority, view, sort, reviewQueue } = html.props
    const workspace = html.input.attrs({ type: 'hidden', name: 'workspace', value: workspaceSlug })
    const mode = view === 'list' ? undefined : html.input.attrs({ type: 'hidden', name: 'view', value: view })
    const query = new URLSearchParams(reviewQueue?.params)
    const preserved = ['review', 'q', 'limit'].flatMap((name) => {
      const value = query.get(name)
      return isNonEmptyText(value) ? [html.input.key(name).attrs({ type: 'hidden', name, value })] : []
    })
    const projectFilter = IssueFilter(html, {
      key: 'project',
      props: { name: 'project', label: 'Project', all: 'All projects', current: projectId, options: projects },
    })
    const statusFilter = IssueFilter(html, {
      key: 'status',
      props: { name: 'status', label: 'Status', all: 'All statuses', current: status, options: statuses },
    })
    const priorityOptions = IssuePriority.literals.map((name) => ({ id: name, name }))
    const priorityFilter = IssueFilter(html, {
      key: 'priority',
      props: {
        name: 'priority',
        label: 'Priority',
        all: 'All priorities',
        current: priority,
        options: priorityOptions,
      },
    })
    const sortFilter =
      view === 'list'
        ? undefined
        : IssueFilter(html, {
            key: 'sort',
            props: {
              name: 'sort',
              label: 'Order',
              all: '',
              current: sort,
              options: workflowSortOptions.map(({ value, label }) => ({ id: value, name: label })),
            },
          })
    const submit = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children('Filter issues')
    return html.form
      .class('flex flex-wrap items-end gap-3')
      .attrs({ method: 'get', action: ISSUES_PATH })
      .children(workspace, mode, preserved, projectFilter, statusFilter, priorityFilter, sortFilter, submit)
  },
})

const IssueViews = Html.component({
  name: 'ProjektorIssueViews',
  props: ListProps.mapFields(Struct.pick(['views', 'view'])),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { view, views } = html.props
    const links = views.map((entry) =>
      html.a
        .key(entry.view)
        .class('underline')
        .attrs({ href: entry.href, 'aria-current': entry.view === view ? 'page' : undefined })
        .children(viewName[entry.view]),
    )
    return html.nav.class('flex flex-wrap gap-4').attr('aria-label', 'Issue views').children(links)
  },
})

const IssueResults = Html.component({
  name: 'ProjektorIssueResults',
  props: ListProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, current, title, issues, view, workflowRows, statuses } = html.props
    const workspaceList = current === 'workspace'
    if (workspaceList && !isNonEmptyText(workspaceSlug)) {
      return html.p.children('Choose a workspace to view its issues.')
    }
    if (view !== 'list' && isNonEmptyText(workspaceSlug)) {
      return IssueWorkflow(html, { props: { view, workspaceSlug, projectId, rows: workflowRows, statuses } })
    }
    return Array.isReadonlyArrayNonEmpty(issues)
      ? IssueTable(html, { props: { title, issues } })
      : html.p.children(workspaceList ? 'No issues match these filters.' : 'No open issues assigned to you.')
  },
})

const IssueCreate = Html.component({
  name: 'ProjektorIssueCreate',
  props: ListProps.mapFields(Struct.pick(['workspaceSlug', 'projectId', 'projects'])),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, projectId, projects } = html.props
    const activeProjects = projects.filter((project) => Predicate.isNullish(project.archived_at))
    const workspace = html.input.attrs({ type: 'hidden', name: 'workspaceSlug', value: workspaceSlug })
    const projectOptions = activeProjects.map((entry) =>
      html.option
        .key(entry.id)
        .attr('value', entry.id)
        .selected(projectId === entry.id)
        .children(entry.name),
    )
    const chooseProject = html.option.attr('value', '').children('Choose a project')
    const project = html.select
      .class(issueControl)
      .attrs({ name: 'projectId', required: '' })
      .children(chooseProject, projectOptions)
    const title = html.input
      .class(issueControl)
      .attrs({ name: 'title', required: '', maxlength: `${MAX_ISSUE_TITLE_LENGTH}` })
    const body = html.textarea
      .class(issueControl)
      .attrs({ name: 'body', rows: '5', maxlength: `${MAX_ISSUE_BODY_LENGTH}` })
    const submit = Button(html, { props: { type: 'submit' } })
      .class(`${issueSubmit} justify-self-start`)
      .children('Create issue')
    const heading = html.summary.class('cursor-pointer font-semibold').children('New issue')
    const form = html.form
      .class('mt-3 grid gap-3')
      .attrs({ method: 'post', action: CREATE_ISSUE_PATH })
      .children(
        workspace,
        html.label.class('grid gap-1').children('Project', project),
        html.label.class('grid gap-1').children('Title', title),
        html.label.class('grid gap-1').children('Description (optional)', body),
        submit,
      )
    return html.details.class('rounded-md border border-border p-4').children(heading, form)
  },
})

const PickIssueProject = Html.component({
  name: 'ProjektorPickIssueProject',
  props: Schema.Struct({ choices: ProjectCatalogSchema, view: IssueViewSchema }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const options = html.props.choices.map(({ id, name, workspace_name }) =>
      html.option.key(id).attr('value', id).children(`${name} · ${workspace_name}`),
    )
    const prompt = html.option.attr('value', '').children('Select a project')
    const select = html.select
      .class('min-w-0 max-w-full')
      .attr('name', 'projectId')
      .attr('required', '')
      .children(prompt, options)
    const view = html.input.attrs({ type: 'hidden', name: 'view', value: html.props.view })
    const submit = Button(html, { props: { type: 'submit' } })
      .class(issueSubmit)
      .children('Continue')
    return html.form
      .attrs({ method: 'get', action: ISSUES_PATH })
      .class('grid min-w-0 gap-2')
      .children(
        html.h2.children('Select a project'),
        html.label.class('min-w-0').children('Project', select),
        view,
        submit,
      )
  },
})

export const IssueListPage = Html.component({
  name: 'ProjektorIssueListPage',
  props: ListProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`${props.title} · ${props.brandName}`), HtmlHead.lang('en')],
  view: (html) => {
    const { props } = html
    const { workspaceSlug, current, title, workspaces, view, next, reviewQueue } = props
    const workspaceList = current === 'workspace'
    const selectedWorkspace = isNonEmptyText(workspaceSlug)
    const choices = props.projectChoices
    const pickProject =
      choices && Array.isReadonlyArrayNonEmpty(choices)
        ? PickIssueProject(html, { props: { choices, view } })
        : undefined
    const navigation = IssueNavigation(html, { props: { workspaceSlug, current } })
    const heading = html.h1.class('text-2xl font-bold').children(title)
    const workspaceLinks = workspaces.map((workspace) => {
      const href = view === 'list' ? issuesHref(workspace.slug) : workflowLocation(workspace.slug, view)
      const link = html.a
        .class('underline')
        .attrs({ href, 'aria-current': workspace.slug === workspaceSlug ? 'true' : undefined })
        .children(workspace.name)
      return html.li.key(workspace.id).children(link)
    })
    const links = html.ul.class('flex flex-wrap gap-4').children(workspaceLinks)
    const workspaceNavigation =
      workspaceList && Array.isReadonlyArrayNonEmpty(workspaces)
        ? html.nav.attr('aria-label', 'Issue workspaces').children(links)
        : undefined
    const reviewNavigation = reviewQueue ? ReviewQueueNavigation(html, { props: reviewQueue }) : undefined
    const filters = selectedWorkspace ? IssueFilters(html, { props }) : undefined
    const create = props.canCreate ? IssueCreate(html, { props }) : undefined
    const views = workspaceList ? IssueViews(html, { props }) : undefined
    const rows = IssueResults(html, { props })
    const nextLink = html.a.class('underline').attr('href', next).children('Next page')
    const listPagination = isNonEmptyText(next)
      ? html.nav.attr('aria-label', 'Issue pages').children(nextLink)
      : undefined
    const pagination = reviewQueue?.review ? ReviewQueuePagination(html, { props: reviewQueue }) : listPagination
    return html.main
      .class('page-container space-y-5')
      .attr('id', 'main-content')
      .children(
        navigation,
        heading,
        workspaceNavigation,
        pickProject,
        views,
        reviewNavigation,
        filters,
        create,
        rows,
        pagination,
      )
  },
})
