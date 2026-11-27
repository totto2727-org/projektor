'use client'

import { useForm } from '@tanstack/react-form'
import { Schema } from 'effect'
import { useRef } from 'react'
import type { ChangeEventHandler, JSX, ReactNode } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'
import { Select } from '@/components/ui/select.tsx'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { CodeHeatmap } from './code-heatmap.tsx'
import {
  AgingWipScatter,
  ArrivalVsCompletionChart,
  BugShareChart,
  CfdChart,
  ReviewLatencyChart,
  ThroughputChart,
  WipChart,
} from './flow-charts.tsx'
import { FormErrors } from './form-ui.tsx'
import { formatCount, formatDuration, formatPercent, rangeFromUrl } from './helpers.ts'
import { MetricsWindowSchema } from './input-schemas.ts'
import { METRIC_DEFINITIONS } from './metric-definitions.ts'
import type { MetricId } from './metric-definitions.ts'
import { MetricHelp, SectionHeading } from './metric-help.tsx'
import type { CodeHeatmapResponse, Distribution, FlowMetrics, HeatmapMode, RangeState } from './types.ts'

// The select supplies a string. The metrics schema validates it before the native GET submission.
type MetricsFormInput = Omit<typeof MetricsWindowSchema.Type, 'granularity'> & { granularity: string }

const GRANULARITY_OPTIONS = [
  { label: 'Weekly', value: 'week' },
  { label: 'Daily', value: 'day' },
]
const METRICS_WINDOW_STANDARD = Schema.toStandardSchemaV1(MetricsWindowSchema)
const METRICS_WINDOW_VALIDATORS = {
  onMount: METRICS_WINDOW_STANDARD,
  onChange: METRICS_WINDOW_STANDARD,
  onSubmit: METRICS_WINDOW_STANDARD,
}

const FLAGGED_TILE_STYLE = { borderColor: 'var(--priority-high-text)', background: 'var(--priority-high-bg)' }

const FLAGGED_VALUE_STYLE = { color: 'var(--priority-high-text)' }
const NO_SUBMISSION_ATTEMPTS = 0

type TileProps = { label: string; value: string } | { metricId: MetricId; value: number }

const StatTile = (props: TileProps): JSX.Element => {
  const flagged = 'metricId' in props && props.value > 0
  return (
    <div
      className={`px-4 py-3 bg-surface border rounded-lg min-w-0 ${flagged ? '' : 'border-border'}`}
      style={flagged ? FLAGGED_TILE_STYLE : undefined}
    >
      <p
        className={`m-0 mb-1 text-[0.72rem] font-semibold text-text-muted uppercase tracking-[0.04em]${'metricId' in props ? ' inline-flex items-center gap-1' : ''}`}
      >
        {'metricId' in props ? METRIC_DEFINITIONS[props.metricId].label : props.label}
        {'metricId' in props && <MetricHelp id={props.metricId} />}
      </p>
      <p
        className={`m-0 text-lg font-semibold ${flagged ? '' : 'text-text-base'}`}
        style={flagged ? FLAGGED_VALUE_STYLE : undefined}
      >
        {props.value}
      </p>
    </div>
  )
}
const DistributionTiles = ({
  metricId,
  title,
  caption,
  dist,
  format = formatDuration,
  showHeading = true,
}: {
  metricId: MetricId
  title?: string
  caption?: string
  dist: Distribution
  format?: (value: number | null) => string
  showHeading?: boolean
}): JSX.Element => (
  <div className='mb-8'>
    {showHeading && <SectionHeading metricId={metricId} title={title} caption={caption} />}
    <div className='grid grid-cols-2 sm:grid-cols-4 gap-3'>
      <StatTile label='Count' value={String(dist.count)} />
      <StatTile label='Avg' value={format(dist.avg)} />
      <StatTile label='p50' value={format(dist.p50)} />
      <StatTile label='p90' value={format(dist.p90)} />
    </div>
  </div>
)
const SectionBand = ({ title, children }: { title?: string; children: ReactNode }): JSX.Element => (
  <section className='mb-10'>
    {isNonEmptyText(title) && (
      <h2 className='m-0 mb-4 pb-2 text-lg font-bold text-text-base border-b border-border'>{title}</h2>
    )}
    <div className='flex flex-col'>{children}</div>
  </section>
)
const ChartSection = ({
  id,
  caption,
  children,
}: {
  id: MetricId
  caption?: string
  children: ReactNode
}): JSX.Element => (
  <div className='mb-8'>
    <SectionHeading metricId={id} caption={caption} />
    <div className='p-4 bg-surface border border-border rounded-lg overflow-x-auto'>{children}</div>
  </div>
)
const FlowBand = ({ metrics }: { metrics: FlowMetrics }): JSX.Element => {
  const renderCumulativeFlowChart = (): JSX.Element => (
    <div className='p-4 bg-surface border border-border rounded-lg overflow-x-auto mb-3'>
      <CfdChart data={metrics.cfdOverTime} />
    </div>
  )

  return (
    <SectionBand title='Flow'>
      <DistributionTiles metricId='lead-time' dist={metrics.leadTime} />
      <DistributionTiles metricId='cycle-time' dist={metrics.cycleTime} />
      <ChartSection id='throughput'>
        <ThroughputChart data={metrics.throughputOverTime} />
      </ChartSection>
      <ChartSection
        id='bug-share'
        caption='Bugs as a share of completed throughput. A rising trend is a quality signal, not just a volume one'
      >
        <BugShareChart data={metrics.bugShareOverTime} bugTypeTracked={metrics.bugTypeTracked} />
      </ChartSection>
      <ChartSection id='wip'>
        <WipChart data={metrics.wipOverTime} />
      </ChartSection>
      <ChartSection
        id='aging-wip'
        caption="Age since claim for every currently open issue, against this window's cycle-time p50/p90. Stuck items show up before they finish and skew the percentiles"
      >
        <AgingWipScatter data={metrics.agingWip} p50={metrics.cycleTime.p50} p90={metrics.cycleTime.p90} />
      </ChartSection>
      <div className='mb-8'>
        <SectionHeading
          metricId='cumulative-flow'
          caption='Issue counts per status category over time. A widening band is where the factory is choking'
        />
        {renderCumulativeFlowChart()}
        <DistributionTiles
          metricId='time-in-progress'
          caption='Review latency has its own breakdown in Efficiency & collaboration, below'
          dist={metrics.timeInProgress}
        />
      </div>
      <ChartSection
        id='arrival-vs-completion'
        caption='Issues created vs completed per bucket, with the net. Is the backlog growing or burning?'
      >
        <ArrivalVsCompletionChart data={metrics.arrivalVsCompletionOverTime} />
      </ChartSection>
    </SectionBand>
  )
}
const EfficiencyBand = ({ metrics }: { metrics: FlowMetrics }): JSX.Element => {
  const renderReviewLatencyChart = (): JSX.Element => (
    <div className='p-4 bg-surface border border-border rounded-lg overflow-x-auto mb-3'>
      <ReviewLatencyChart data={metrics.reviewLatencyOverTime} />
    </div>
  )

  return (
    <SectionBand title='Efficiency & collaboration'>
      <DistributionTiles
        metricId='flow-efficiency'
        caption='Lease-held time ÷ lead time. How much of the wait, not just the work, was agent-driven'
        dist={metrics.flowEfficiency}
        format={formatPercent}
      />
      <DistributionTiles metricId='autonomy-ratio' dist={metrics.autonomyRatio} format={formatPercent} />
      <div className='mb-8'>
        <SectionHeading metricId='review-latency' />
        {renderReviewLatencyChart()}
        <DistributionTiles metricId='review-latency' dist={metrics.reviewLatency} showHeading={false} />
      </div>
      <DistributionTiles
        metricId='human-interventions'
        title='Human interventions per issue'
        dist={metrics.humanInterventions}
        format={formatCount}
      />
    </SectionBand>
  )
}
const FactoryHealthBand = ({ health }: { health: FlowMetrics['factoryHealth'] }): JSX.Element => {
  const renderFactoryHealthTiles = (): JSX.Element => (
    <div className='grid grid-cols-2 sm:grid-cols-4 gap-3'>
      <StatTile metricId='lease-expiries' value={health.leaseExpiries} />
      <StatTile metricId='abandoned-claims' value={health.abandonedClaims} />
      <StatTile metricId='gate-rejections' value={health.gateRejections} />
      <StatTile metricId='wip-cap-pressure' value={health.wipCapPressure} />
    </div>
  )

  return (
    <SectionBand title='Factory health'>
      <div className='mb-8'>
        <p className='m-0 mb-3 text-[0.72rem] text-text-muted'>
          Fault signals for the factory itself, for the selected window. A low background rate is normal. Watch the
          trend, not any single nonzero tile.
        </p>
        {renderFactoryHealthTiles()}
      </div>
    </SectionBand>
  )
}
interface RangeControlState<Errors extends unknown[]> {
  range: MetricsFormInput
  canSubmit: boolean
  errors: Errors
  showErrors: boolean
}

interface MetricsDateRangeFieldProps {
  id: string
  label: string
  max?: string
  min?: string
  name: string
  onBlur: () => void
  onChange: ChangeEventHandler<HTMLInputElement>
  value: string
}

const renderMetricsDateRangeField = ({
  id,
  label,
  max,
  min,
  name,
  onBlur,
  onChange,
  value,
}: MetricsDateRangeFieldProps): JSX.Element => (
  <label className='text-[0.7rem] text-text-muted' htmlFor={id}>
    {label}
    <input
      id={id}
      type='date'
      name={name}
      aria-label={`${label} date`}
      value={value}
      max={max}
      min={min}
      required
      onBlur={onBlur}
      onChange={onChange}
      className='block px-2 py-[0.3rem] border border-border rounded text-sm bg-bg text-text-base mt-[0.2rem]'
    />
  </label>
)

interface MetricsDateFieldState {
  state: { value: string }
  handleBlur: () => void
  handleChange: (value: string) => void
}

const renderMetricsDateField = ({
  field,
  id,
  label,
  max,
  min,
  name,
}: {
  field: MetricsDateFieldState
  id: string
  label: string
  max?: string
  min?: string
  name: string
}): JSX.Element =>
  renderMetricsDateRangeField({
    id,
    label,
    max,
    min,
    name,
    onBlur: field.handleBlur,
    onChange: (event) => {
      field.handleChange(event.currentTarget.value)
    },
    value: field.state.value,
  })

const renderMetricsGranularityField = (field: {
  state: { value: string }
  handleChange: (value: string) => void
}): JSX.Element => (
  <Select
    value={field.state.value}
    options={GRANULARITY_OPTIONS}
    ariaLabel='Chart granularity'
    onChange={field.handleChange}
  />
)

const selectRangeControls = <Errors extends unknown[]>(state: {
  values: MetricsFormInput
  canSubmit: boolean
  errors: Errors
  isDirty: boolean
  submissionAttempts: number
}): RangeControlState<Errors> => ({
  range: state.values,
  canSubmit: state.canSubmit,
  errors: state.errors,
  showErrors: state.isDirty || state.submissionAttempts > NO_SUBMISSION_ATTEMPTS,
})

const metricsRangeFormDefaults = function metricsRangeFormDefaults({
  projectId,
  workspaceSlug,
  initialUrl,
  initialRange,
  heatmapMode,
}: {
  projectId: string
  workspaceSlug: string
  initialUrl: string
  initialRange?: RangeState
  heatmapMode: HeatmapMode
}): MetricsFormInput {
  return {
    workspaceSlug,
    projectId,
    ...(initialRange ?? rangeFromUrl(new URL(initialUrl))),
    heatmapMode,
    prefix: new URL(initialUrl).searchParams.get('prefix') ?? '',
  }
}

const renderMetricsRangeControls = <Errors extends unknown[]>({
  canSubmit,
  errors,
  granularityField,
  heatmapMode,
  projectId,
  range,
  showErrors,
  sinceField,
  untilField,
  workspaceSlug,
}: RangeControlState<Errors> & {
  granularityField: ReactNode
  heatmapMode: HeatmapMode
  projectId: string
  sinceField: ReactNode
  untilField: ReactNode
  workspaceSlug: string
}): JSX.Element => (
  <>
    <input type='hidden' name='projectId' value={projectId} />
    <input type='hidden' name='workspace' value={workspaceSlug} />
    <input type='hidden' name='granularity' value={range.granularity} />
    <input type='hidden' name='heatmapMode' value={heatmapMode} />
    <input type='hidden' name='prefix' value={range.prefix} />
    {sinceField}
    {untilField}
    <div className='text-[0.7rem] text-text-muted'>
      Granularity
      <div className='mt-[0.2rem]'>{granularityField}</div>
    </div>
    <Button type='submit' variant='outline' size='sm' disabled={!canSubmit}>
      Apply
    </Button>
    {showErrors && <FormErrors errors={errors} />}
  </>
)

const MetricsRangeForm = ({
  projectId,
  workspaceSlug,
  initialUrl,
  initialRange,
  heatmapMode,
}: {
  projectId: string
  workspaceSlug: string
  initialUrl: string
  initialRange?: RangeState
  heatmapMode: HeatmapMode
}): JSX.Element => {
  const defaults = useFormDefaults<MetricsFormInput>(() =>
    metricsRangeFormDefaults({
      workspaceSlug,
      projectId,
      initialUrl,
      initialRange,
      heatmapMode,
    }),
  )
  const element = useRef<HTMLFormElement>(null)
  const form = useForm({
    defaultValues: defaults,
    validators: METRICS_WINDOW_VALIDATORS,
    onSubmit: () => element.current?.submit(),
  })
  const renderRangeControls = ({
    range,
    canSubmit,
    errors,
    showErrors,
  }: RangeControlState<typeof form.state.errors>): JSX.Element =>
    renderMetricsRangeControls({
      canSubmit,
      errors,
      granularityField: <form.Field name='granularity'>{(field) => renderMetricsGranularityField(field)}</form.Field>,
      heatmapMode,
      projectId,
      range,
      showErrors,
      sinceField: (
        <form.Field name='since'>
          {(field) =>
            renderMetricsDateField({
              field,
              id: 'metrics-since',
              label: 'From',
              max: range.until,
              name: 'since',
            })
          }
        </form.Field>
      ),
      untilField: (
        <form.Field name='until'>
          {(field) =>
            renderMetricsDateField({
              field,
              id: 'metrics-until',
              label: 'To',
              min: range.since,
              name: 'until',
            })
          }
        </form.Field>
      ),
      workspaceSlug,
    })

  return (
    <form
      ref={element}
      method='get'
      action={new URL(initialUrl).pathname}
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
      className='flex flex-wrap items-end gap-4 mb-6'
    >
      <form.Subscribe<RangeControlState<typeof form.state.errors>> selector={selectRangeControls}>
        {renderRangeControls}
      </form.Subscribe>
    </form>
  )
}

/**
 * All primary charts and heatmap arrive in SSR props. Applying a range is a normal GET.
 *
 * @param {{ projectId: string; workspaceSlug: string; initialMetrics: FlowMetrics; initialUrl: string; initialRange?: RangeState; initialHeatmap?: CodeHeatmapResponse | null; heatmapMode?: HeatmapMode; heatmapError?: string | null }} props The project scope, server-rendered metrics, range, and optional heatmap result.
 * @returns {JSX.Element} The project metrics view with its URL-backed range controls.
 */
export const MetricsDashboard = ({
  projectId,
  workspaceSlug,
  initialMetrics: metrics,
  initialUrl,
  initialRange,
  initialHeatmap = null,
  heatmapMode = 'claims',
  heatmapError,
}: {
  projectId: string
  workspaceSlug: string
  initialMetrics: FlowMetrics
  initialUrl: string
  initialRange?: RangeState
  initialHeatmap?: CodeHeatmapResponse | null
  heatmapMode?: HeatmapMode
  heatmapError?: string | null
}): JSX.Element => {
  return (
    <div>
      <h1 className='m-0 mb-5 text-2xl font-bold text-text-base'>Metrics</h1>
      <MetricsRangeForm
        projectId={projectId}
        workspaceSlug={workspaceSlug}
        initialUrl={initialUrl}
        initialRange={initialRange}
        heatmapMode={heatmapMode}
      />
      <FlowBand metrics={metrics} />
      <EfficiencyBand metrics={metrics} />
      <SectionBand>
        <CodeHeatmap data={initialHeatmap} mode={heatmapMode} initialUrl={initialUrl} error={heatmapError} />
      </SectionBand>
      <FactoryHealthBand health={metrics.factoryHealth} />
    </div>
  )
}
