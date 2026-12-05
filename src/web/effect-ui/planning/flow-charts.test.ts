// @vitest-environment jsdom

import { Context, DateTime, Layer, Predicate, Schema } from 'effect'
import { HttpRouter } from 'effect/http'
import { Html, HtmlServer } from 'effect/ui/html'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_OK } from '#contracts/http-status.ts'
import { formatUtcDatePrefix } from '#contracts/time.ts'
import { MetricsSchema } from '#contracts/web-schemas/planning.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { projectOverviewRoutes } from '@/effect-ui/projects/routes.ts'
import { featureDatabase, planningIds } from '@/features/planning/action-test-fixture.ts'
import { dateEpochStart } from '@/features/planning/helpers.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'

import { METRICS, planningHref } from './contract.ts'
import { metricsFlowCharts } from './flow-charts.ts'
import { staticSsr } from './frame.ts'
import { metricTables } from './metrics-page.ts'
import { planningRoutes } from './routes.ts'

type Metrics = typeof MetricsSchema.Type
const distribution = {
  count: 0,
  // oxlint-disable-next-line unicorn/no-null -- The Core response contract encodes an empty average as JSON null.
  avg: null,
  // oxlint-disable-next-line unicorn/no-null -- The Core response contract encodes an empty percentile as JSON null.
  p50: null,
  // oxlint-disable-next-line unicorn/no-null -- The Core response contract encodes an empty percentile as JSON null.
  p90: null,
}
const empty: Metrics = {
  leadTime: distribution,
  cycleTime: distribution,
  reviewLatency: distribution,
  humanInterventions: distribution,
  autonomyRatio: distribution,
  timeInProgress: distribution,
  flowEfficiency: distribution,
  wipOverTime: [],
  throughputOverTime: [],
  bugShareOverTime: [],
  bugTypeTracked: true,
  reviewLatencyOverTime: [],
  cfdOverTime: [],
  arrivalVsCompletionOverTime: [],
  agingWip: [],
  factoryHealth: { leaseExpiries: 0, abandonedClaims: 0, gateRejections: 0, wipCapPressure: 0 },
}
const time = ['2026-09-01', '2026-09-02', '2026-09-03'] as const
const Charts = Html.component({
  name: 'NativeFlowChartsFixture',
  props: MetricsSchema,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => metricsFlowCharts(html, html.props),
})
const doc = (content: string): Document => new DOMParser().parseFromString(content, 'text/html')
const render = async (props: Partial<Metrics>): Promise<Document> => {
  const result = await runTestEffect(HtmlServer.renderToHtml(Charts, { ...empty, ...props }, staticSsr))
  return doc(result.html)
}
const chart = (page: Document, id: string): Element => {
  const figure = page.querySelector(`[data-flow-chart="${id}"]`)
  assert(figure instanceof HTMLElement)
  return figure
}
const vertexY = (shape: Element, index: number): number => {
  const coords = shape.getAttribute('points')?.split(' ')
  const ordinate = coords?.[index * 2 + 1]
  assert(Predicate.isString(ordinate))
  return Number(ordinate)
}

describe('native SVG flow charts', () => {
  test('stacks raw CFD counts once with the raw row total at the top', async () => {
    const page = await render({
      cfdOverTime: time.map((bucketStart) => ({ bucketStart, backlogTodo: 4, inProgress: 3, inReview: 2, done: 1 })),
    })
    const graph = chart(page, 'cfd')
    const bands = [...graph.querySelectorAll('polygon')]
    const top = bands.at(-1)
    assert(top instanceof SVGElement)
    const counts = bands.map((band) => Math.abs(vertexY(band, 0) - vertexY(band, 5)))
    const total = Math.abs(vertexY(top, 0) - vertexY(bands[0], 5))
    expect(counts.map((height) => Math.round((height / total) * 10))).toStrictEqual([1, 2, 3, 4])
    expect(graph.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Cumulative flow')
    expect(graph.querySelector('[role="img"]')?.namespaceURI).toBe('http://www.w3.org/2000/svg')
  })

  test('keeps missing review and bug samples as gaps and formats the bug share as a percentage', async () => {
    const data: Metrics = {
      ...empty,
      reviewLatencyOverTime: [
        { bucketStart: time[0], p50: 300 },
        // oxlint-disable-next-line unicorn/no-null -- A bucket without reviews has a null median in the Core response.
        { bucketStart: time[1], p50: null },
        { bucketStart: time[2], p50: 300 },
      ],
      bugShareOverTime: [
        { bucketStart: time[0], total: 4, bugCount: 1, bugSharePercent: 0.25 },
        // oxlint-disable-next-line unicorn/no-null -- A bucket without completions has a null fraction in the Core response.
        { bucketStart: time[1], total: 0, bugCount: 0, bugSharePercent: null },
        { bucketStart: time[2], total: 4, bugCount: 1, bugSharePercent: 0.25 },
      ],
    }
    const page = await render(data)
    const graphs = ['bug-share', 'review-latency'].map((id) => chart(page, id))
    const pathPattern = /^M[\d.]+ [\d.]+ M[\d.]+ [\d.]+$/u
    expect(graphs.map((figure) => figure.querySelector('path')?.getAttribute('d'))).toStrictEqual([
      expect.stringMatching(pathPattern),
      expect.stringMatching(pathPattern),
    ])
    expect(graphs.map((figure) => figure.querySelectorAll('circle').length)).toStrictEqual([2, 2])
    expect(chart(page, 'bug-share').textContent).toContain('100%')
    const bugTable = metricTables(data).find(({ title }) => title === 'Bug share')
    expect(bugTable?.rows[0]?.at(-1)).toBe('25%')
  })

  test('keeps signed net activity, aging status groups and percentile references', async () => {
    const page = await render({
      arrivalVsCompletionOverTime: [
        { bucketStart: time[0], created: 1, completed: 3, net: -2 },
        { bucketStart: time[1], created: 5, completed: 3, net: 2 },
      ],
      cycleTime: { count: 1, avg: 1800, p50: 1800, p90: 3600 },
      agingWip: [
        { id: 'a', status: 'in_progress', ageSeconds: 400 },
        { id: 'b', status: 'in_review', ageSeconds: 4500 },
      ],
    })
    const rate = chart(page, 'arrival-completion')
    const aging = chart(page, 'aging-wip')
    expect(rate.textContent).toContain('-2')
    expect(rate.querySelector('[data-series^="Net"] path')?.getAttribute('stroke-dasharray')).toBe('3 3')
    const [progress, review] = [...aging.querySelectorAll('circle')].map((dot) => Number(dot.getAttribute('cx')))
    expect(progress).toBeLessThan(review)
    expect(aging.querySelectorAll('[role="img"] line[stroke-dasharray]')).toHaveLength(2)
    expect(aging.textContent).toContain('p90 cycle time')
  })

  test('labels public-data markup as text and distinguishes missing bug tracking', async () => {
    const label = '<script>alert(1)</script>'
    const page = await render({ bugTypeTracked: false, throughputOverTime: [{ bucketStart: label, count: 1 }] })
    expect(page.querySelector('svg script')).toBeNull()
    expect(chart(page, 'throughput').querySelector('[role="img"]')?.textContent).toContain(label)
    expect(chart(page, 'bug-share').textContent).toContain('Not tracked')
    const noCompletions = await render({})
    expect(chart(noCompletions, 'bug-share').textContent).toContain('No completed issues yet')
  })
})

const seedProject = (): { environment: ReturnType<typeof testEnvironment>; day: string; id: string } => {
  const database = featureDatabase()
  const id = planningIds.project
  const day = formatUtcDatePrefix(DateTime.nowUnsafe())
  const seconds = dateEpochStart(day)
  database.sqlite
    .prepare(
      "INSERT INTO projects (id,workspace_id,name,key,slug,created_at,updated_at) VALUES (?,'w1','Planning','PLAN','planning',?,?)",
    )
    .run(id, seconds, seconds)
  database.sqlite
    .prepare(
      "INSERT INTO issues (id,workspace_id,project_id,number,title,created_by_id,created_at,updated_at,status_category,done_at) VALUES ('finished','w1',?,1,'Finished','u1',?,?,'done',?)",
    )
    .run(id, seconds, seconds, seconds)
  const environment = testEnvironment(database.db, 'owner@example.test', {
    DEFAULT_WORKSPACE_SLUG: 'alpha',
    AUTO_JOIN_ROLE: 'none',
  })
  return { environment, day, id }
}

const sharedCharts = (page: Document): { throughput: boolean; bands: number; table: boolean } => ({
  throughput: chart(page, 'throughput').querySelector('rect') instanceof SVGElement,
  bands: chart(page, 'cfd').querySelectorAll('polygon').length,
  table: [...page.querySelectorAll('table caption')].some(({ textContent }) => textContent === 'Throughput'),
})

describe('native flow charts over scoped Core-backed routes', () => {
  test('serves charts with the same meaning and table fallbacks in Overview and Metrics', async () => {
    expect.hasAssertions()
    const { environment, day, id } = seedProject()
    const template = '<!doctype html><html><head></head><body><!--app-html--></body></html>'
    const document = (page: Parameters<typeof HtmlServer.document>[1]): string => HtmlServer.document(template, page)
    const app = HttpRouter.toWebHandler(Layer.merge(planningRoutes(document), projectOverviewRoutes(document)))
    const get = async (path: string): Promise<Document> => {
      const request = new Request(`https://front.example${path}`)
      const services = await runTestEffect(makeRequestServices(request, environment))
      const response = await app.handler(request, Context.make(RequestServices, services))
      expect(response.status).toBe(HTTP_OK)
      return doc(await response.text())
    }
    try {
      const overview = await get(`/projects/view/planning?projectId=${id}&workspace=alpha`)
      const metrics = await get(
        planningHref(
          METRICS,
          { workspaceSlug: 'alpha', projectId: id },
          { since: day, until: day, granularity: 'day' },
        ),
      )
      expect(overview.querySelectorAll('[data-flow-chart]')).toHaveLength(2)
      expect(metrics.querySelectorAll('[data-flow-chart]')).toHaveLength(7)
      const expected = { throughput: true, bands: 4, table: true }
      expect([sharedCharts(overview), sharedCharts(metrics)]).toStrictEqual([expected, expected])
    } finally {
      await app.dispose()
    }
  })
})
