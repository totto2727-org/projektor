import { Context, DateTime, Effect, Layer, Predicate, Schema } from 'effect'
import { HttpRouter } from 'effect/http'
import { Html, HtmlServer } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_OK } from '#contracts/http-status.ts'
import { formatUtcDatePrefix } from '#contracts/time.ts'
import { MetricsSchema } from '#contracts/web-schemas/planning.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { projectOverviewRoutes } from '@/effect-ui/projects/routes.ts'
import { dateEpochStart } from '@/features/planning/helpers.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { featureDatabase, planningIds } from '@/test/feature-fixture.ts'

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
const withCharts = async (props: Partial<Metrics>, check: (root: Locator.Node) => void): Promise<void> => {
  const program = HtmlPlay.make(Charts, { ...empty, ...props }).pipe(
    Effect.tap(({ root }) =>
      Effect.sync(() => {
        check(root.container)
      }),
    ),
    Effect.asVoid,
    Effect.scoped,
    Effect.provide(TestHost.layer()),
  )
  return runTestEffect(program)
}
const chart = (root: Locator.Node, id: string): Locator.Node => Locator.get(root, Locator.attr('data-flow-chart', id))
const vertexY = (shape: Locator.Node, index: number): number => {
  const coords = shape.attrs?.points?.split(' ')
  const ordinate = coords?.[index * 2 + 1]
  assert(Predicate.isString(ordinate))
  return Number(ordinate)
}

describe('native SVG flow charts', () => {
  test('stacks raw CFD counts once with the raw row total at the top', async () => {
    expect.hasAssertions()
    const cfdOverTime = time.map((bucketStart) => ({
      bucketStart,
      backlogTodo: 4,
      inProgress: 3,
      inReview: 2,
      done: 1,
    }))
    await withCharts({ cfdOverTime }, (page) => {
      const graph = chart(page, 'cfd')
      const svg = Locator.get(graph, HtmlLocator.role('img', { name: 'Cumulative flow' }))
      expect(svg.tag).toBe('svg')
      const bands = Locator.all(svg, Locator.tag('polygon'))
      const top = bands.at(-1)
      assert(Predicate.isNotNullish(top))
      const counts = bands.map((band) => Math.abs(vertexY(band, 0) - vertexY(band, 5)))
      const total = Math.abs(vertexY(top, 0) - vertexY(bands[0], 5))
      expect(counts.map((height) => Math.round((height / total) * 10))).toStrictEqual([1, 2, 3, 4])
    })
  })

  test('keeps missing review and bug samples as gaps and formats the bug share as a percentage', async () => {
    expect.hasAssertions()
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
    await withCharts(data, (page) => {
      const graphs = ['bug-share', 'review-latency'].map((id) => chart(page, id))
      const pathPattern = /^M[\d.]+ [\d.]+ M[\d.]+ [\d.]+$/u
      expect(graphs.map((figure) => Locator.get(figure, Locator.tag('path')).attrs?.d)).toStrictEqual([
        expect.stringMatching(pathPattern),
        expect.stringMatching(pathPattern),
      ])
      expect(graphs.map((figure) => Locator.all(figure, Locator.tag('circle')).length)).toStrictEqual([2, 2])
      expect(Locator.textOf(chart(page, 'bug-share'))).toContain('100%')
    })
    const bugTable = metricTables(data).find(({ title }) => title === 'Bug share')
    expect(bugTable?.rows[0]?.at(-1)).toBe('25%')
  })

  test('keeps signed net activity, aging status groups and percentile references', async () => {
    expect.hasAssertions()
    const data = {
      arrivalVsCompletionOverTime: [
        { bucketStart: time[0], created: 1, completed: 3, net: -2 },
        { bucketStart: time[1], created: 5, completed: 3, net: 2 },
      ],
      cycleTime: { count: 1, avg: 1800, p50: 1800, p90: 3600 },
      agingWip: [
        { id: 'a', status: 'in_progress', ageSeconds: 400 },
        { id: 'b', status: 'in_review', ageSeconds: 4500 },
      ],
    } satisfies Partial<Metrics>
    await withCharts(data, (page) => {
      const rate = chart(page, 'arrival-completion')
      const aging = chart(page, 'aging-wip')
      expect(Locator.textOf(rate)).toContain('-2')
      const net = Locator.get(rate, Locator.attr('data-series', /^Net/u))
      expect(Locator.get(net, Locator.tag('path')).attrs?.['stroke-dasharray']).toBe('3 3')
      const [progress, review] = Locator.all(aging, Locator.tag('circle')).map((dot) => Number(dot.attrs?.cx))
      expect(progress).toBeLessThan(review)
      const plot = Locator.get(aging, HtmlLocator.role('img'))
      const guides = Locator.and(Locator.tag('line'), Locator.attr('stroke-dasharray'))
      expect(Locator.all(plot, guides)).toHaveLength(2)
      expect(Locator.textOf(aging)).toContain('p90 cycle time')
    })
  })

  test('labels public-data markup as text and distinguishes missing bug tracking', async () => {
    expect.hasAssertions()
    const label = '<script>alert(1)</script>'
    const props = { ...empty, bugTypeTracked: false, throughputOverTime: [{ bucketStart: label, count: 1 }] }
    await withCharts(props, (page) => {
      const throughput = Locator.get(chart(page, 'throughput'), HtmlLocator.role('img'))
      expect(Locator.query(throughput, Locator.tag('script'))).toBeUndefined()
      expect(Locator.textOf(throughput)).toContain(label)
      expect(Locator.textOf(chart(page, 'bug-share'))).toContain('Not tracked')
    })
    const { html } = await runTestEffect(HtmlServer.renderToHtml(Charts, props, staticSsr))
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain(label)
    await withCharts({}, (page) => {
      expect(Locator.textOf(chart(page, 'bug-share'))).toContain('No completed issues yet')
    })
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

const expectSharedCharts = (html: string): void => {
  const throughput = /<figure\b[^>]* data-flow-chart="throughput"[^>]*>[\s\S]*?<\/figure>/u.exec(html)?.[0]
  const cfd = /<figure\b[^>]* data-flow-chart="cfd"[^>]*>[\s\S]*?<\/figure>/u.exec(html)?.[0]
  expect(throughput).toMatch(/<svg\b[^>]*>[\s\S]*?<rect\b/u)
  expect(cfd?.match(/<polygon\b/gu)).toHaveLength(4)
  expect(html).toMatch(/<caption\b[^>]*>Throughput<\/caption>/u)
}

describe('native flow charts over scoped Core-backed routes', () => {
  test('serves charts with the same meaning and table fallbacks in Overview and Metrics', async () => {
    expect.hasAssertions()
    const { environment, day, id } = seedProject()
    const template = '<!doctype html><html><head></head><body><!--app-html--></body></html>'
    const document = (page: Parameters<typeof HtmlServer.document>[1]): string => HtmlServer.document(template, page)
    const app = HttpRouter.toWebHandler(Layer.merge(planningRoutes(document), projectOverviewRoutes(document)))
    const get = async (path: string): Promise<string> => {
      const request = new Request(`https://front.example${path}`)
      const services = await runTestEffect(makeRequestServices(request, environment))
      const response = await app.handler(request, Context.make(RequestServices, services))
      expect(response.status).toBe(HTTP_OK)
      return response.text()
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
      expect(overview.match(/<figure\b[^>]* data-flow-chart=/gu)).toHaveLength(2)
      expect(metrics.match(/<figure\b[^>]* data-flow-chart=/gu)).toHaveLength(7)
      expectSharedCharts(overview)
      expectSharedCharts(metrics)
    } finally {
      await app.dispose()
    }
  })
})
