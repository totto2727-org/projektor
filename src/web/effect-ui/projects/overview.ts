import { Array, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { DeploymentBrand } from '#contracts/deployment-brand.ts'
import { MAX_PROJECT_DESCRIPTION_LENGTH } from '#contracts/project-limits.ts'
import { FlowMetricsSchema, ProjectOverviewSchema, ProjectSchema } from '#contracts/web-schemas/projects.ts'
import { overviewFlowCharts } from '@/effect-ui/planning/flow-charts.ts'

import { PROJECT_ARCHIVE_PATH, PROJECT_DESCRIPTION_PATH } from './paths.ts'

const ProjectEditor = Html.component({
  name: 'ProjektorProjectEditor',
  props: Schema.Struct({ project: ProjectSchema, workspace: Schema.String }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { project, workspace } = html.props
    const selectors = (): (typeof html.input)[] => [
      html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').attr('value', workspace),
      html.input.attr('type', 'hidden').attr('name', 'projectId').attr('value', project.id),
    ]
    const editor = html.textarea
      .attr('name', 'description')
      .attr('maxlength', String(MAX_PROJECT_DESCRIPTION_LENGTH))
      .value(project.description ?? '')
    const description = html.form
      .attr('method', 'post')
      .attr('action', PROJECT_DESCRIPTION_PATH)
      .children(
        selectors(),
        html.label.class('grid gap-1').children('Description', editor),
        Button(html, { props: { type: 'submit' } }).children('Save description'),
      )
    const archived = Predicate.isNotNullish(project.archivedAt)
    const archiveNotice = html.p
      .class('text-sm text-text-muted')
      .children(
        archived
          ? 'Restoring returns this project and its content to shared views.'
          : 'Archiving hides this project from shared views. Its issues, wiki pages, and attachments are kept.',
      )
    const archive = html.form
      .attr('method', 'post')
      .attr('action', PROJECT_ARCHIVE_PATH)
      .children(
        selectors(),
        html.input
          .attr('type', 'hidden')
          .attr('name', 'operation')
          .attr('value', archived ? 'restore' : 'archive'),
        Button(html, { props: { type: 'submit' } }).children(archived ? 'Unarchive project' : 'Archive project'),
      )
    return html.details.children(html.summary.children('Edit project'), archiveNotice, description, archive)
  },
})

const ProjectFlow = Html.component({
  name: 'ProjektorProjectFlow',
  props: FlowMetricsSchema,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { throughputOverTime, cfdOverTime } = html.props
    const throughput = throughputOverTime.map(({ bucketStart, count }) =>
      html.tr
        .key(bucketStart)
        .children(html.th.attr('scope', 'row').children(bucketStart), html.td.children(String(count))),
    )
    const cfd = cfdOverTime.map(({ bucketStart, backlogTodo, inProgress, inReview, done }) =>
      html.tr
        .key(bucketStart)
        .children(
          html.th.attr('scope', 'row').children(bucketStart),
          html.td.children(String(backlogTodo)),
          html.td.children(String(inProgress)),
          html.td.children(String(inReview)),
          html.td.children(String(done)),
        ),
    )
    const throughputHeadings = ['Period', 'Done'].map((name) => html.th.key(name).attr('scope', 'col').children(name))
    const flowHeadings = ['Period', 'Backlog and to do', 'In progress', 'In review', 'Done'].map((name) =>
      html.th.key(name).attr('scope', 'col').children(name),
    )
    const throughputHeader = html.thead.children(html.tr.children(throughputHeadings))
    const flowHeader = html.thead.children(html.tr.children(flowHeadings))
    const throughputTable = html.table.children(
      html.caption.children('Throughput'),
      throughputHeader,
      html.tbody.children(throughput),
    )
    const flowTable = html.table.children(
      html.caption.children('Cumulative flow by status'),
      flowHeader,
      html.tbody.children(cfd),
    )
    const tables = html.details.children(html.summary.children('View time series'), throughputTable, flowTable)
    const charts = overviewFlowCharts(html, html.props)
    return html.section.class('grid gap-3').children(html.h2.children('Flow metrics'), charts, tables)
  },
})

export const ProjectOverviewProps = Schema.Struct({
  brand: DeploymentBrand,
  overview: ProjectOverviewSchema,
  workspace: Schema.String,
  canEdit: Schema.Boolean,
})

export const ProjectOverview = Html.component({
  name: 'ProjektorProjectOverview',
  props: ProjectOverviewProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props: { brand, overview } }) => [
    Head.title(`${overview.project.name} · ${brand.name}`),
    HtmlHead.lang('en'),
  ],
  view: (html) => {
    const {
      overview: { project, issues, wiki, flow },
      workspace,
      canEdit,
    } = html.props
    const selectors = { projectId: project.id, workspace }
    const query = new URLSearchParams(selectors)
    const home = html.a.attr('href', `/?${new URLSearchParams({ workspace })}`).children('Projects')
    const navigation = html.nav
      .attr('aria-label', 'Project')
      .class('flex flex-wrap gap-4')
      .children(
        home,
        html.a.attr('href', `/issues?${query}`).children('Issues'),
        html.a.attr('href', `/wiki?${query}`).children('Wiki'),
        html.a.attr('href', `/sprints?${query}`).children('Sprints'),
        html.a.attr('href', `/epics?${query}`).children('Epics'),
        html.a.attr('href', `/metrics?${query}`).children('Metrics'),
      )
    const issueRows = issues.map(({ id, title, project_key: key, number, status_name: statusName }) => {
      const href = `/issues/view?${new URLSearchParams({ id, ...selectors })}`
      const reference = Predicate.isNotNullish(key) ? `${key}-${number}` : `#${number}`
      return html.li
        .key(id)
        .children(html.a.attr('href', href).children(`${reference} ${title}`), ` · ${statusName ?? 'Unscheduled'}`)
    })
    const wikiRows = wiki.map(({ id, slug, title }) =>
      html.li.key(id).children(html.a.attr('href', `/wiki/${encodeURIComponent(slug)}?${query}`).children(title)),
    )
    const title = html.h1.class('text-2xl font-bold').children(project.name)
    const status = html.p.children(
      Predicate.isNotNullish(project.archivedAt) ? `${project.key} · Archived` : project.key,
    )
    const description = html.p.children(project.description ?? 'No description yet.')
    const editor = canEdit ? ProjectEditor(html, { props: { project, workspace } }) : undefined
    const heading = html.header.children(title, status, description, editor)
    return html.main
      .class('page-container grid gap-4')
      .children(
        navigation,
        heading,
        ProjectFlow(html, { props: flow }),
        html.section.children(
          html.h2.children('Recent issues'),
          Array.isReadonlyArrayEmpty(issueRows) ? html.p.children('No issues yet.') : html.ul.children(issueRows),
        ),
        html.section.children(
          html.h2.children('Recent wiki pages'),
          Array.isReadonlyArrayEmpty(wikiRows) ? html.p.children('No wiki pages yet.') : html.ul.children(wikiRows),
        ),
      )
  },
})
