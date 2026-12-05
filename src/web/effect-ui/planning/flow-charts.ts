import { Array, Predicate } from 'effect'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { MetricsSchema } from '#contracts/web-schemas/planning.ts'
import type { FlowMetrics } from '#contracts/web-schemas/projects.ts'
import { formatDuration, formatPercent } from '@/features/planning/helpers.ts'

// oxlint-disable-next-line eslint/id-length -- H is the upstream type of the native HTML/SVG builder.
type HtmlBuilder = Html.H<never>
type Node = View.Content<never>
type Metrics = typeof MetricsSchema.Type
type Samples = (number | null | undefined)[]
type AxisFormat = (value: number) => string

interface Series {
  label: string
  values: (number | undefined)[]
  color: string
  dash?: string
}
interface Tick {
  position: number
  label: string
}
interface Chart {
  id: string
  title: string
  empty: string
  ticks: Tick[]
  format?: AxisFormat
  axis?: 'percent'
  marks:
    | { kind: 'bars' | 'lines' | 'stack'; series: Series[] }
    | { kind: 'scatter'; series: [Series, ...Series[]]; positions: number[] }
    | { kind: 'empty' }
}
interface Scale {
  yAt: (value: number) => number
  ticks: number[]
}
interface Vertex {
  x: number
  y: number
}

const width = 440
const height = 176
const left = 56
const right = 424
const top = 10
const bottom = 150
const axisDivisions = 4
const zero = 0
const one = 1
const half = 0.5
const halfWidthDivisor = 2
const axisLabelGap = { left: 6, baseline: 4, bottom: 20 }
const barMaxWidth = 32
const barSpacingRatio = 0.76
const groupPosition = { in_progress: 0.25, in_review: 0.75 }
const hashMultiplier = 31
const jitterSteps = 1023
const jitterWidth = 0.24
const accent = 'var(--accent)'
const muted = 'var(--text-muted)'
const plotWidth = right - left
const abscissa = (position: number): number => left + position * plotWidth
const at = (index: number, count: number): number => (index + half) / count
const xy = (point: Vertex): string => `${point.x} ${point.y}`
const bounded = (value: number | null | undefined): number | undefined =>
  Predicate.isNotNullish(value) && Number.isFinite(value)
    ? Math.max(-Number.MAX_SAFE_INTEGER, Math.min(value, Number.MAX_SAFE_INTEGER))
    : undefined

const dates = (labels: string[]): Tick[] => {
  const indexes = new Set([zero, Math.floor(labels.length * half), labels.length - one])
  return labels.flatMap((label, index) => (indexes.has(index) ? [{ position: at(index, labels.length), label }] : []))
}
const bucketTicks = (buckets: Iterable<Pick<FlowMetrics['throughputOverTime'][number], 'bucketStart'>>): Tick[] => {
  const labels = Array.map(Array.fromIterable(buckets), ({ bucketStart }) => bucketStart)
  return dates(labels)
}

interface Extent {
  low: number
  high: number
}
const extend = (extent: Extent, sample: number | undefined): Extent => {
  const value = sample ?? zero
  return { low: Math.min(extent.low, value), high: Math.max(extent.high, value) }
}
const range = (sets: Series[]): Extent =>
  Array.reduce(sets, { low: zero, high: zero }, (extent, { values }) => Array.reduce(values, extent, extend))

const scale = (sets: Series[], axis?: Chart['axis']): Scale => {
  const { low, high } = range(sets)
  const step = axis === 'percent' ? one / axisDivisions : Math.max(one, Math.ceil((high - low) / axisDivisions))
  const first = axis === 'percent' ? zero : Math.floor(low / step)
  const last = axis === 'percent' ? axisDivisions : Math.max(first + one, Math.ceil(high / step))
  const ticks = Array.makeBy(last - first + one, (index) => (first + index) * step)
  const yAt = (value: number): number => {
    const fraction = (value / step - first) / (last - first)
    return bottom - Math.min(one, Math.max(zero, fraction)) * (bottom - top)
  }
  return { yAt, ticks }
}

const text = (html: HtmlBuilder, label: string, point: Vertex & { anchor: 'end' | 'middle' }): Node => {
  // Axis labels are text nodes, not raw SVG markup or geometry attributes.
  const attrs = { x: String(point.x), y: String(point.y), 'text-anchor': point.anchor, 'font-size': '12', fill: muted }
  return html.svgText.attrs(attrs).children(label)
}
const axes = (html: HtmlBuilder, chart: Chart, ordinate: Scale): Node[] => {
  const format = chart.format ?? String
  const grid = ordinate.ticks.map((value) => {
    const level = ordinate.yAt(value)
    const vertical = String(level)
    const stroke = value === zero ? muted : 'var(--border)'
    const rule = html.line.attrs({ x1: String(left), x2: String(right), y1: vertical, y2: vertical, stroke })
    const caption = text(html, format(value), {
      x: left - axisLabelGap.left,
      y: level + axisLabelGap.baseline,
      anchor: 'end',
    })
    return html.g.children(rule, caption)
  })
  const tickLabels = chart.ticks.map(({ label, position }) =>
    text(html, label, {
      x: abscissa(position),
      y: bottom + axisLabelGap.bottom,
      anchor: position > groupPosition.in_review ? 'end' : 'middle',
    }),
  )
  return [...grid, ...tickLabels]
}

const bars = (html: HtmlBuilder, series: Series, ordinate: Scale): Node[] => {
  const baseline = ordinate.yAt(zero)
  const barWidth = Math.min(barMaxWidth, (plotWidth / series.values.length) * barSpacingRatio)
  return series.values.map((raw, index) => {
    const level = ordinate.yAt(raw ?? zero)
    const center = abscissa(at(index, series.values.length))
    return html.rect.attrs({
      x: String(center - barWidth / halfWidthDivisor),
      y: String(Math.min(level, baseline)),
      width: String(barWidth),
      height: String(Math.abs(level - baseline)),
      fill: series.color,
    })
  })
}

const lines = (html: HtmlBuilder, series: Series, ordinate: Scale): Node[] => {
  const circles: Node[] = []
  const path = series.values.flatMap((value, index) => {
    if (Predicate.isNullish(value)) {
      return []
    }
    const point = { x: abscissa(at(index, series.values.length)), y: ordinate.yAt(value) }
    const startsRun = index === zero || Predicate.isNullish(series.values[index - one])
    const isolated = Predicate.isNullish(series.values[index + one]) && startsRun
    if (isolated) {
      circles.push(html.circle.attrs({ cx: String(point.x), cy: String(point.y), r: '3', fill: series.color }))
    }
    return `${startsRun ? 'M' : 'L'}${xy(point)}`
  })
  const stroke = { stroke: series.color, 'stroke-width': '2', 'stroke-dasharray': series.dash }
  return [html.path.attrs({ ...stroke, d: path.join(' '), fill: 'none' }), ...circles]
}

interface Band extends Series {
  baseline: number[]
  values: number[]
}
const stack = (sets: Series[]): Band[] =>
  Array.reduce(sets, Array.empty<Band>(), (bands, item) => {
    // Raw status counts are combined with the previous band's height exactly once.
    const baseline = bands[bands.length - one]?.values ?? []
    const values = item.values.map((raw, index) => (baseline[index] ?? zero) + Math.max(zero, raw ?? zero))
    bands.push({ ...item, values, baseline })
    return bands
  })
const edge = (html: HtmlBuilder, band: Band, ordinate: Scale): Node => {
  const count = band.values.length
  const vertices = (values: number[]): Vertex[] => {
    if (count === one) {
      const level = ordinate.yAt(values[0] ?? zero)
      return [
        { x: left, y: level },
        { x: right, y: level },
      ]
    }
    return Array.makeBy(count, (index) => ({ x: abscissa(at(index, count)), y: ordinate.yAt(values[index] ?? zero) }))
  }
  const lower = vertices(band.baseline).toReversed()
  const points = [...vertices(band.values), ...lower].map((point) => xy(point)).join(' ')
  return html.polygon.attrs({ points, fill: band.color })
}

const scatter = (html: HtmlBuilder, chart: Extract<Chart['marks'], { kind: 'scatter' }>, ordinate: Scale): Node[] => {
  const [points, ...guides] = chart.series
  const circles = points.values.map((raw, index) => {
    const position = chart.positions[index] ?? half
    const center = abscissa(position)
    const level = ordinate.yAt(raw ?? zero)
    return html.circle.attrs({ cx: String(center), cy: String(level), r: '3', fill: points.color })
  })
  const rules = guides.map((guide) => {
    const level = String(ordinate.yAt(guide.values[0] ?? zero))
    return html.line.attrs({
      x1: String(left),
      x2: String(right),
      y1: level,
      y2: level,
      stroke: guide.color,
      'stroke-dasharray': guide.dash,
    })
  })
  return [...rules, ...circles]
}

const legend = (html: HtmlBuilder, series: Series[]): Node => {
  const keys = series.map(({ color, label, dash }) => {
    const swatch = html.line.attrs({
      x1: '0',
      x2: '20',
      y1: '4',
      y2: '4',
      stroke: color,
      'stroke-width': '4',
      'stroke-dasharray': dash,
    })
    const icon = html.svg
      .attrs({ viewBox: '0 0 20 8', width: '20', height: '8', 'aria-hidden': 'true' })
      .children(swatch)
    return html.li.class('inline-flex items-center gap-2').children(icon, label)
  })
  return html.ul.class('mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm').children(keys)
}

const renderMarks = (
  html: HtmlBuilder,
  marks: Exclude<Chart['marks'], { kind: 'empty' }>,
  layout: { bands: Band[]; ordinate: Scale },
): Node[] => {
  const { bands, ordinate } = layout
  const group = (series: Series, nodes: Node[]): Node => html.g.attr('data-series', series.label).children(nodes)
  if (marks.kind === 'scatter') {
    return scatter(html, marks, ordinate)
  }
  if (marks.kind === 'stack') {
    return bands.map((band) => group(band, [edge(html, band, ordinate)]))
  }
  const draw = marks.kind === 'bars' ? bars : lines
  return marks.series.map((series) => group(series, draw(html, series, ordinate)))
}

const graph = (html: HtmlBuilder, chart: Chart): Node => {
  const { marks } = chart
  if (marks.kind === 'empty') {
    return html.p.class('text-sm text-text-muted').children(chart.empty)
  }
  const bands = marks.kind === 'stack' ? stack(marks.series) : []
  const topBand = bands.at(-one)
  const ordinate = scale(Predicate.isNullish(topBand) ? marks.series : [topBand], chart.axis)
  const plot = renderMarks(html, marks, { bands, ordinate })
  const orderedSeries = marks.kind === 'stack' ? marks.series.toReversed() : marks.series
  const attrs = {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': chart.title,
    'aria-description': 'Exact values are in the tables below.',
  } as const
  const svg = html.svg
    .attrs(attrs)
    .class('block w-full')
    .children(axes(html, chart, ordinate), plot)
  return html.div.children(svg, legend(html, orderedSeries))
}

const render = (html: HtmlBuilder, charts: Chart[]): Node => {
  const figures = charts.map((chart) => {
    const caption = html.figcaption.class('font-medium').children(chart.title)
    return html.figure
      .attr('data-flow-chart', chart.id)
      .class('min-w-0 rounded-md border border-border p-4')
      .children(caption, graph(html, chart))
  })
  return html.div.class('grid gap-4 lg:grid-cols-2').children(figures)
}

type SeriesStyle = Pick<Series, 'color' | 'dash'>
const makeSeries = (label: string, values: Samples, style?: SeriesStyle): Series => ({
  label,
  values: values.map((value) => bounded(value)),
  color: style?.color ?? accent,
  dash: style?.dash,
})
const nonzero = (values: Samples): boolean => values.some((value) => (bounded(value) ?? zero) !== zero)
const defined = (values: Samples): boolean => values.some((value) => Predicate.isNotNullish(bounded(value)))
const emptyMarks = { kind: 'empty' } as const

const overview = ({ throughputOverTime, cfdOverTime }: FlowMetrics): Chart[] => {
  const throughput = throughputOverTime.map(({ count }) => count)
  const statuses = [
    makeSeries(
      'Done',
      cfdOverTime.map(({ done }) => done),
      { color: 'var(--chart-seq-4)' },
    ),
    makeSeries(
      'In review',
      cfdOverTime.map(({ inReview }) => inReview),
      { color: 'var(--chart-seq-3)' },
    ),
    makeSeries(
      'In progress',
      cfdOverTime.map(({ inProgress }) => inProgress),
      { color: 'var(--chart-seq-2)' },
    ),
    makeSeries(
      'Backlog / Todo',
      cfdOverTime.map(({ backlogTodo }) => backlogTodo),
      { color: 'var(--chart-seq-1)' },
    ),
  ]
  const volume: Chart['marks'] = nonzero(throughput)
    ? { kind: 'bars', series: [makeSeries('Completed', throughput)] }
    : emptyMarks
  const flow = statuses.some(({ values }) => nonzero(values))
    ? ({ kind: 'stack', series: statuses } as const)
    : emptyMarks
  return [
    {
      id: 'throughput',
      title: 'Throughput',
      empty: 'No completed issues yet',
      ticks: bucketTicks(throughputOverTime),
      marks: volume,
    },
    {
      id: 'cfd',
      title: 'Cumulative flow',
      empty: 'No issues in this window yet',
      ticks: bucketTicks(cfdOverTime),
      marks: flow,
    },
  ]
}

const lineMarks = (series: Series[], available: boolean): Chart['marks'] =>
  available ? { kind: 'lines', series } : emptyMarks

const trends = (data: Metrics): Chart[] => {
  const bugShare = data.bugShareOverTime.map(({ bugSharePercent }) => bugSharePercent)
  const bugEmpty = data.bugTypeTracked
    ? 'No completed issues yet'
    : 'Not tracked: no task type keyed "bug" exists in this workspace'
  const bugs = lineMarks([makeSeries('Bug share', bugShare)], data.bugTypeTracked && defined(bugShare))
  const review = data.reviewLatencyOverTime.map(({ p50 }) => p50)
  const latency = lineMarks([makeSeries('Median', review)], defined(review))
  const count = data.wipOverTime.map((point) => point.count)
  const wip = lineMarks([makeSeries('In progress', count)], nonzero(count))
  const { arrivalVsCompletionOverTime: rate } = data
  const rateSeries = [
    makeSeries(
      'Created',
      rate.map(({ created }) => created),
      { color: 'var(--chart-secondary)', dash: '8 3' },
    ),
    makeSeries(
      'Completed',
      rate.map(({ completed }) => completed),
    ),
    makeSeries(
      'Net (created − completed)',
      rate.map(({ net }) => net),
      { color: muted, dash: '3 3' },
    ),
  ]
  const arrival = lineMarks(
    rateSeries,
    rate.some(({ created, completed }) => created !== zero || completed !== zero),
  )
  return [
    {
      id: 'bug-share',
      title: 'Bug share',
      empty: bugEmpty,
      ticks: bucketTicks(data.bugShareOverTime),
      marks: bugs,
      format: formatPercent,
      axis: 'percent',
    },
    {
      id: 'review-latency',
      title: 'Review latency over time',
      empty: 'No review-latency data yet',
      ticks: bucketTicks(data.reviewLatencyOverTime),
      marks: latency,
      format: formatDuration,
    },
    {
      id: 'wip',
      title: 'Work in progress over time',
      empty: 'No WIP data yet',
      ticks: dates(data.wipOverTime.map(({ date }) => date)),
      marks: wip,
    },
    {
      id: 'arrival-completion',
      title: 'Arrival vs completion',
      empty: 'No arrivals or completions yet',
      ticks: bucketTicks(rate),
      marks: arrival,
    },
  ]
}

const jitter = (id: string): number => {
  const hash = Array.reduce(
    id,
    zero,
    (seed, char) => (Math.imul(seed, hashMultiplier) + (char.codePointAt(zero) ?? zero)) % jitterSteps,
  )
  const offset = (hash + jitterSteps) % jitterSteps
  return (offset / jitterSteps - half) * jitterWidth
}
const aging = ({ agingWip, cycleTime }: Metrics): Chart => {
  const ticks = [
    { position: groupPosition.in_progress, label: 'In progress' },
    { position: groupPosition.in_review, label: 'In review' },
  ]
  const positions = agingWip.map(({ id, status }) => groupPosition[status] + jitter(id))
  const guides = [
    makeSeries('p50 cycle time', [cycleTime.p50], { color: muted, dash: '5 4' }),
    makeSeries('p90 cycle time', [cycleTime.p90], { color: muted, dash: '2 2' }),
  ]
  const age = makeSeries(
    'Age since claim',
    agingWip.map(({ ageSeconds }) => ageSeconds),
  )
  const series: [Series, ...Series[]] = [age, ...guides.filter(({ values }) => defined(values))]
  const marks = agingWip.length > zero ? ({ kind: 'scatter', positions, series } as const) : emptyMarks
  return {
    id: 'aging-wip',
    title: 'Aging work in progress',
    empty: 'No issues currently in progress or review',
    ticks,
    marks,
    format: formatDuration,
  }
}

export const overviewFlowCharts = (html: HtmlBuilder, data: FlowMetrics): Node => render(html, overview(data))
export const metricsFlowCharts = (html: HtmlBuilder, data: Metrics): Node =>
  render(html, [...overview(data), ...trends(data), aging(data)])
