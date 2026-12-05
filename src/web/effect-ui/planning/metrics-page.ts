/* oxlint-disable unicorn/max-nested-calls -- The native HTML builder mirrors the semantic element tree for forms and tables. */
import { Array, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { MAX_HEATMAP_PREFIX_LENGTH } from '#contracts/web-limits.ts'
import { MetricsSchema } from '#contracts/web-schemas/planning.ts'
import type { HeatmapSchema } from '#contracts/web-schemas/planning.ts'
import { formatCount, formatDuration, formatPercent } from '@/features/planning/helpers.ts'
import { MetricsWindowSchema } from '@/features/planning/input-schemas.ts'

import { METRICS, planningHref } from './contract.ts'
import { metricsFlowCharts } from './flow-charts.ts'
import { PlanningNavigation, ProjectFrame } from './navigation.ts'

const field = 'w-full rounded-md border border-border bg-surface px-3 py-2'
const panel = 'rounded-md border border-border p-4'
const statuses = ['Date', 'Backlog / Todo', 'In progress', 'In review', 'Done']
const TableProps = Schema.Struct({
  title: Schema.String,
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.String)),
})
type MetricTable = typeof TableProps.Type
const table = (title: string, columns: MetricTable['columns'], rows: MetricTable['rows']): MetricTable => ({
  title,
  columns,
  rows,
})
const textOrMissing = (value: number | undefined): string => (Predicate.isNullish(value) ? '—' : String(value))

const DataTable = Html.component({
  name: 'ProjektorMetricsTable',
  props: TableProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { title, columns, rows } = html.props
    const head = html.thead.children(
      html.tr.children(
        columns.map((label) =>
          html.th.key(label).attr('scope', 'col').class('border-b border-border p-2').children(label),
        ),
      ),
    )
    const body = html.tbody.children(
      rows.map(([label, ...cells], index) =>
        html.tr.key(String(index)).children(
          html.th.attr('scope', 'row').class('border-b border-border p-2').children(label),
          cells.map((value, column) =>
            html.td.key(String(column)).class('border-b border-border p-2 tabular-nums').children(value),
          ),
        ),
      ),
    )
    const block = Array.isReadonlyArrayNonEmpty(rows)
      ? html.div
          .class('mt-3 overflow-x-auto')
          .children(
            html.table.class('w-full text-left').children(html.caption.class('sr-only').children(title), head, body),
          )
      : html.p.children('No data in this view.')
    return html.details.class(panel).children(html.summary.class('cursor-pointer font-medium').children(title), block)
  },
})

type Metrics = typeof MetricsSchema.Type
type Distribution = Metrics['leadTime']
const distribution = (label: string, data: Distribution, format: (value: number | undefined) => string): string[] => [
  label,
  String(data.count),
  format(data.avg),
  format(data.p50),
  format(data.p90),
]

export const metricTables = (data: Metrics): MetricTable[] => [
  table(
    'Cycle, lead, and review times',
    ['Metric', 'Samples', 'Average', 'Median', '90th percentile'],
    [
      distribution('Lead time', data.leadTime, formatDuration),
      distribution('Cycle time', data.cycleTime, formatDuration),
      distribution('Review latency', data.reviewLatency, formatDuration),
      distribution('Time in progress', data.timeInProgress, formatDuration),
      distribution('Flow efficiency', data.flowEfficiency, formatPercent),
      distribution('Autonomy ratio', data.autonomyRatio, formatPercent),
      distribution('Human interventions', data.humanInterventions, formatCount),
    ],
  ),
  table(
    'Cumulative flow',
    statuses,
    data.cfdOverTime.map((row) => [
      row.bucketStart,
      String(row.backlogTodo),
      String(row.inProgress),
      String(row.inReview),
      String(row.done),
    ]),
  ),
  table(
    'Throughput',
    ['Date', 'Completed'],
    data.throughputOverTime.map(({ bucketStart, count }) => [bucketStart, String(count)]),
  ),
  table(
    'Work in progress over time',
    ['Date', 'In progress'],
    data.wipOverTime.map(({ date, count }) => [date, String(count)]),
  ),
  table(
    'Arrival vs completion',
    ['Date', 'Created', 'Completed', 'Net'],
    data.arrivalVsCompletionOverTime.map(({ bucketStart, created, completed, net }) => [
      bucketStart,
      String(created),
      String(completed),
      String(net),
    ]),
  ),
  table(
    'Review latency over time',
    ['Date', 'Median'],
    data.reviewLatencyOverTime.map(({ bucketStart, p50 }) => [bucketStart, formatDuration(p50)]),
  ),
  table(
    'Bug share',
    ['Date', 'Completed', 'Bugs', 'Share'],
    data.bugTypeTracked
      ? data.bugShareOverTime.map(({ bucketStart, total, bugCount, bugSharePercent }) => [
          bucketStart,
          String(total),
          String(bugCount),
          formatPercent(bugSharePercent),
        ])
      : [],
  ),
  table(
    'Aging work in progress',
    ['Issue ID', 'Status', 'Age'],
    data.agingWip.map(({ id, status, ageSeconds }) => [id, status, formatDuration(ageSeconds)]),
  ),
  table(
    'Factory health',
    ['Metric', 'Count'],
    [
      ['Lease expiries', String(data.factoryHealth.leaseExpiries)],
      ['Abandoned claims', String(data.factoryHealth.abandonedClaims)],
      ['Gate rejections', String(data.factoryHealth.gateRejections)],
      ['WIP cap pressure', String(data.factoryHealth.wipCapPressure)],
    ],
  ),
]

const heatmapQuery = (window: typeof MetricsWindowSchema.Type, prefix: string): string =>
  planningHref(METRICS, window, {
    since: window.since,
    until: window.until,
    granularity: window.granularity,
    heatmapMode: window.heatmapMode,
    prefix,
  })

export const MetricsPage = Html.component({
  name: 'ProjektorMetrics',
  props: Schema.Struct({
    ...ProjectFrame.fields,
    window: MetricsWindowSchema,
    flow: MetricsSchema,
    heatmap: Schema.optional(
      Schema.Struct({
        total: Schema.Number,
        rows: Schema.Array(
          Schema.Struct({
            path: Schema.String,
            label: Schema.String,
            issues: Schema.String,
            events: Schema.String,
            folder: Schema.Boolean,
          }),
        ),
      }),
    ),
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`Metrics · ${props.projectName} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { target, projectHref, projectName, window, flow, heatmap } = html.props
    const filter = html.form
      .attr('method', 'get')
      .attr('action', METRICS)
      .attr('aria-label', 'Metrics date range and heatmap')
      .class('flex flex-wrap items-end gap-3')
      .children(
        html.input.attr('type', 'hidden').attr('name', 'workspace').value(target.workspaceSlug),
        html.input.attr('type', 'hidden').attr('name', 'projectId').value(target.projectId),
        html.label.children(
          'From (UTC)',
          html.input.class(field).attr('type', 'date').attr('name', 'since').attr('required', '').value(window.since),
        ),
        html.label.children(
          'To (UTC)',
          html.input.class(field).attr('type', 'date').attr('name', 'until').attr('required', '').value(window.until),
        ),
        html.label.children(
          'Bucket size',
          html.select
            .class(field)
            .attr('name', 'granularity')
            .children(
              html.option
                .attr('value', 'day')
                .selected(window.granularity === 'day')
                .children('Daily'),
              html.option
                .attr('value', 'week')
                .selected(window.granularity === 'week')
                .children('Weekly'),
            ),
        ),
        html.label.children(
          'Heatmap mode',
          html.select
            .class(field)
            .attr('name', 'heatmapMode')
            .children(
              html.option
                .attr('value', 'claims')
                .selected(window.heatmapMode === 'claims')
                .children('Claims'),
              html.option
                .attr('value', 'contention')
                .selected(window.heatmapMode === 'contention')
                .children('Contention'),
            ),
        ),
        html.label.children(
          'Code path prefix',
          html.input
            .class(field)
            .attr('name', 'prefix')
            .attr('maxlength', String(MAX_HEATMAP_PREFIX_LENGTH))
            .value(window.prefix),
        ),
        Button(html, { props: { type: 'submit' } })
          .class(panel)
          .children('Apply filters'),
      )
    const heatRows = heatmap?.rows.map((row) =>
      html.li
        .key(row.path)
        .children(
          row.folder
            ? html.a.attr('href', heatmapQuery(window, row.path)).children(`${row.label}/`)
            : html.span.children(row.label),
          html.span.class('text-text-muted').children(` · ${row.issues} issues · ${row.events} events`),
        ),
    )
    const code = html.section
      .class('grid gap-3')
      .children(
        html.h2.class('text-xl font-semibold').children('Code heatmap'),
        window.prefix ? html.a.attr('href', heatmapQuery(window, '')).children('Show all paths') : undefined,
        heatmap
          ? html.p.children(`${heatmap.total} distinct issues in this view.`)
          : html.p.children('Code heatmap is temporarily unavailable.'),
        heatRows ? html.ul.class('grid gap-2').children(heatRows) : undefined,
      )
    return html.main.class('page-container grid gap-4').children(
      PlanningNavigation(html, { props: { target, projectHref, projectName, page: METRICS } }),
      html.h1.class('text-2xl font-bold').children('Metrics'),
      filter,
      metricsFlowCharts(html, flow),
      metricTables(flow).map((props) => DataTable(html, { key: props.title, props })),
      code,
    )
  },
})

type Heatmap = NonNullable<(typeof MetricsPage.props.Type)['heatmap']>
export const heatmapModel = (
  result: typeof HeatmapSchema.Type,
  mode: (typeof MetricsWindowSchema.Type)['heatmapMode'],
): Heatmap => ({
  total: result.totalDistinctIssues,
  rows: result.entries.map((row) => ({
    path: row.path,
    label: row.segment,
    folder: !row.isLeaf,
    issues: textOrMissing(mode === 'claims' ? row.distinctIssueCount : row.distinctRejectedIssueCount),
    events: textOrMissing(mode === 'claims' ? row.claimCount : row.conflictCount),
  })),
})
