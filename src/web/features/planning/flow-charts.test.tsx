// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { Iterable } from 'effect'
import { isValidElement } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import type * as Recharts from 'recharts'
import { assert, afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { ChartContainer, ChartTooltipContent } from '@/components/generated/chart.tsx'

import {
  AgingWipScatter,
  ArrivalVsCompletionChart,
  BugShareChart,
  CfdChart,
  ReviewLatencyChart,
  ThroughputChart,
  WipChart,
} from './flow-charts.tsx'

// These mocks observe the public Recharts data/primitive boundary, not visual appearance.
// MetricsDashboard.test.tsx separately renders actual Recharts components.
type MockPrimitive = (props: Record<string, unknown> & { children?: Awaited<ReactNode> }) => ReactNode

const recorder = vi.hoisted(() => {
  const calls = new Map<string, Record<string, unknown>[]>()
  const primitive = (name: string): MockPrimitive => {
    const Primitive: MockPrimitive = (props) => {
      const entries = calls.get(name) ?? []
      entries.push(props)
      calls.set(name, entries)
      return props.children
    }
    return Primitive
  }
  return { calls, primitive }
})
vi.mock(import('recharts'), () =>
  Object.fromEntries(
    [
      'ResponsiveContainer',
      'Area',
      'AreaChart',
      'Bar',
      'BarChart',
      'CartesianGrid',
      'ComposedChart',
      'Legend',
      'Line',
      'LineChart',
      'ReferenceLine',
      'Scatter',
      'Tooltip',
      'XAxis',
      'YAxis',
    ].map((name) => [name, recorder.primitive(name)]),
  ),
)
const first = (name: string): Record<string, unknown> => {
  const props = recorder.calls.get(name)?.[0]
  assert.exists(props, `Missing ${name}`)
  return props
}
const tooltipProps = function tooltipProps(): ComponentProps<typeof ChartTooltipContent> {
  const { content } = first('Tooltip')
  assert(isValidElement<ComponentProps<typeof ChartTooltipContent>>(content), 'Missing tooltip content')
  return content.props
}

const missingCycleTimes = {
  // oxlint-disable-next-line unicorn/no-null -- The metrics API reports null p50 when there are no cycle-time samples.
  p50: null,
  // oxlint-disable-next-line unicorn/no-null -- The metrics API reports null p90 when there are no cycle-time samples.
  p90: null,
}
const emptyChartConfig = {}
// oxlint-disable-next-line unicorn/no-null -- Recharts must retain explicit missing values alongside zero.
const missingSeriesData = [{ missing: null, count: 0 }]
const formatSeriesValue = (value: unknown): string => `formatted ${String(value)}`
const seriesTooltip = <ChartTooltipContent hideLabel formatter={formatSeriesValue} />

const setUp = (): void => {
  recorder.calls.clear()
}

describe('flow chart public data and primitive semantics', () => {
  beforeEach(setUp)

  afterEach(cleanup)

  test('formats zero but leaves missing series values unformatted when Recharts includes them', async () => {
    const { BarChart, Bar, Tooltip } = await vi.importActual<typeof Recharts>('recharts')
    render(
      <ChartContainer config={emptyChartConfig}>
        <BarChart width={320} height={200} data={missingSeriesData}>
          <Bar dataKey='missing' isAnimationActive={false} />
          <Bar dataKey='absent' isAnimationActive={false} />
          <Bar dataKey='count' isAnimationActive={false} />
          <Tooltip active defaultIndex={0} filterNull={false} isAnimationActive={false} content={seriesTooltip} />
        </BarChart>
      </ChartContainer>,
    )
    await expect(screen.findByText('formatted 0')).resolves.toBeInstanceOf(Element)
    expect(screen.getByText('missing')).toBeInstanceOf(Element)
    expect(screen.getByText('absent')).toBeInstanceOf(Element)
    expect(screen.queryAllByText(/^formatted /u)).toHaveLength(1)
  })

  test('formats throughput tooltip dates and count labels with the original contract', () => {
    const metrics = { throughput: [{ bucketStart: '2026-10-01', count: 4 }] }
    render(<ThroughputChart data={metrics.throughput} />)
    const props = tooltipProps()
    expect(props.labelFormatter?.('2026-10-01', [])).toBe('Oct 1, 2026')
    render(props.formatter?.(4, 'count', { graphicalItemId: 'test', dataKey: 'count', name: 'count', value: 4 }, 0, []))
    expect(screen.getByText('Issues completed')).toBeInstanceOf(Element)
    expect(screen.getByText('4 completed')).toBeInstanceOf(Element)
  })

  test('uses the WIP payload date when generated tooltip passes its numeric-axis config label', () => {
    const metrics = { wip: [{ date: '2026-10-01', count: 3 }] }
    render(<WipChart data={metrics.wip} />)
    const props = tooltipProps()
    expect(
      props.labelFormatter?.('WIP', [{ graphicalItemId: 'test', dataKey: 'count', payload: { date: '2026-10-01' } }]),
    ).toBe('Oct 1, 2026')
    render(props.formatter?.(3, 'count', { graphicalItemId: 'test', dataKey: 'count', name: 'count', value: 3 }, 0, []))
    expect(screen.getByText('3 in progress')).toBeInstanceOf(Element)
  })

  test('stacks raw CFD counts once, bottom-up, with linear geometry and existing sequential tokens', () => {
    const data = Object.freeze([{ bucketStart: '2026-10-01', backlogTodo: 4, inProgress: 3, inReview: 2, done: 1 }])
    render(<CfdChart data={data} />)
    expect(first('AreaChart').data).toBe(data)
    expect(recorder.calls.get('Area')).toMatchObject(
      ['done', 'inReview', 'inProgress', 'backlogTodo'].map((dataKey) => ({
        dataKey,
        stackId: 'states',
        type: 'linear',
        fillOpacity: 1,
      })),
    )
    const chart = screen.getByTestId('flow-chart-cfd')
    expect(chart.textContent).toContain('--color-backlogTodo: var(--chart-seq-1)')
    expect(chart.textContent).toContain('--color-done: var(--chart-seq-4)')
    expect(chart.dataset.chart).toMatch(/^chart-flow-cfd-[a-zA-Z0-9_-]+$/u)
  })

  test('accepts readonly throughput without cloning or modifying its counts', () => {
    const data = Object.freeze([{ bucketStart: '2026-10-01', count: 4 }])
    render(<ThroughputChart data={data} />)
    expect(first('BarChart').data).toBe(data)
    expect(first('Bar').dataKey).toBe('count')
    expect(first('YAxis').allowDecimals).toBe(false)
  })
})

describe('flow series and gaps', () => {
  beforeEach(setUp)

  afterEach(cleanup)

  test('retains fraction bounds and null gaps, including zero as a real bug-share signal', () => {
    const metrics = {
      bugShare: [
        { bucketStart: '2026-10-01', total: 4, bugCount: 0, bugSharePercent: 0 },
        // oxlint-disable-next-line unicorn/no-null -- Buckets with no issues report an explicit null share to keep a gap in the line.
        { bucketStart: '2026-10-02', total: 0, bugCount: 0, bugSharePercent: null },
      ],
    }
    render(<BugShareChart data={metrics.bugShare} bugTypeTracked />)
    expect(first('LineChart').data).toBe(metrics.bugShare)
    expect(first('Line').connectNulls).toBe(false)
    expect(first('YAxis').domain).toStrictEqual([0, 1])
    expect(first('Line').dataKey).toBe('bugSharePercent')
  })

  test('retains review p50 and null gaps rather than filling absent samples', () => {
    const metrics = {
      reviewLatency: [
        { bucketStart: '2026-10-01', p50: 1800 },
        // oxlint-disable-next-line unicorn/no-null -- Buckets with no review samples report a null latency to keep a gap in the line.
        { bucketStart: '2026-10-02', p50: null },
      ],
    }
    render(<ReviewLatencyChart data={metrics.reviewLatency} />)
    expect(first('LineChart').data).toBe(metrics.reviewLatency)
    expect(first('Line').dataKey).toBe('p50')
    expect(first('Line').connectNulls).toBe(false)
  })

  test('preserves elapsed-time WIP spacing instead of treating irregular dates as equidistant', () => {
    const metrics = {
      wip: [
        { date: '2026-10-01', count: 3 },
        { date: '2026-10-04', count: 1 },
      ],
    }
    render(<WipChart data={metrics.wip} />)
    expect(first('LineChart').data).toStrictEqual([
      { date: '2026-10-01', count: 3, timestamp: 1_790_812_800_000 },
      { date: '2026-10-04', count: 1, timestamp: 1_791_072_000_000 },
    ])
    expect(first('XAxis').scale).toBe('time')
    expect(first('XAxis').type).toBe('number')
  })

  test('retains arrivals, completions and signed net with a dashed net line', () => {
    const metrics = { arrivals: [{ bucketStart: '2026-10-01', created: 2, completed: 4, net: -2 }] }
    render(<ArrivalVsCompletionChart data={metrics.arrivals} />)
    expect(first('LineChart').data).toBe(metrics.arrivals)
    expect(recorder.calls.get('Line')?.map((line) => line.dataKey)).toStrictEqual(['created', 'completed', 'net'])
    expect(recorder.calls.get('Line')?.[2].strokeDasharray).toBe('4 4')
  })
})

describe('aging chart semantics', () => {
  beforeEach(setUp)

  afterEach(cleanup)

  test('preserves aging jitter, status groups, zero baseline, headroom and defined p50/p90 guides', () => {
    const metrics = {
      aging: [
        { id: 'i1', status: 'in_progress' as const, ageSeconds: 100 },
        { id: 'i2', status: 'in_review' as const, ageSeconds: 200 },
      ],
    }
    render(<AgingWipScatter data={metrics.aging} p50={0} p90={300} />)
    expect(first('XAxis').domain).toStrictEqual([-0.5, 1.5])
    expect(first('XAxis').ticks).toStrictEqual([0, 1])
    expect(first('YAxis').domain).toStrictEqual([0, 330])
    expect(recorder.calls.get('ReferenceLine')?.map((line) => line.y)).toStrictEqual([0, 300])
    const jitterCoordinate: unknown = expect.any(Number)
    expect(first('ComposedChart').data).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({ ageSeconds: 100, id: 'i1', x: jitterCoordinate }),
        expect.objectContaining({ ageSeconds: 200, id: 'i2', x: jitterCoordinate }),
      ]),
    )
  })

  test('omits unavailable aging guides and keeps all-zero ages renderable', () => {
    const metrics = { aging: [{ id: 'i1', status: 'in_progress' as const, ageSeconds: 0 }] }
    render(<AgingWipScatter data={metrics.aging} p50={missingCycleTimes.p50} p90={missingCycleTimes.p90} />)
    expect(recorder.calls.get('ReferenceLine')).toBeUndefined()
    expect(first('YAxis').domain).toStrictEqual([0, 1])
    const props = tooltipProps()
    const { container } = render(
      props.formatter?.(0.125, 'x', { graphicalItemId: 'test', dataKey: 'x', name: 'x', value: 0.125 }, 0, []),
    )
    expect(container.hasChildNodes()).toBe(false)
    render(
      props.formatter?.(
        3600,
        'ageSeconds',
        { graphicalItemId: 'test', dataKey: 'ageSeconds', name: 'ageSeconds', value: 3600 },
        1,
        [],
      ),
    )
    expect(screen.getByText('Age since claim')).toBeInstanceOf(Element)
    expect(screen.getByText('1.0h')).toBeInstanceOf(Element)
  })

  test('preserves empty and untracked messages instead of plotting synthetic values', () => {
    expect.hasAssertions()
    const metrics = { throughput: [], cfd: [], bugShare: [], reviewLatency: [], wip: [], arrivals: [], aging: [] }
    render(
      <>
        <ThroughputChart data={metrics.throughput} />
        <CfdChart data={metrics.cfd} />
        <BugShareChart data={metrics.bugShare} bugTypeTracked={false} />
        <ReviewLatencyChart data={metrics.reviewLatency} />
        <WipChart data={metrics.wip} />
        <ArrivalVsCompletionChart data={metrics.arrivals} />
        <AgingWipScatter data={metrics.aging} p50={missingCycleTimes.p50} p90={missingCycleTimes.p90} />
      </>,
    )
    Iterable.forEach(
      [
        'No completed issues yet',
        'No issues in this window yet',
        'Not tracked: no task type keyed "bug" exists in this workspace',
        'No review-latency data yet',
        'No WIP data yet',
        'No arrivals or completions yet',
        'No issues currently in progress or review',
      ],
      (message) => {
        expect(screen.getByText(message)).toBeInstanceOf(Element)
      },
    )
    expect(recorder.calls.size).toBe(0)
  })
})
