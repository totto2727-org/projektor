import { expect } from '@playwright/test'
import type { Locator, APIRequestContext, Page, TestInfo } from '@playwright/test'

import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { checkpoint } from './browser-audit.ts'
import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const JSON_INDENT = 2

const NO_MATCHES = 0

const ZERO_PIXELS = 0

const LATEST_SAMPLE_INDEX = -1

const CFD_BAND_COUNT = 4

const seedChartMetrics = async ({
  request,
  project,
  suffix,
  headers,
  testInfo,
}: {
  request: APIRequestContext
  project: Awaited<ReturnType<typeof readAcceptanceJson<'project'>>>
  suffix: string
  headers: { 'X-Workspace-Slug': string }
  testInfo: TestInfo
}): Promise<void> => {
  // Public API transitions stamp the persisted timestamps read through Core by Web.
  // No DB edits, client props injection or chart implementation mocks.
  await runInOrder(
    ['backlog', 'in_progress', 'in_progress', 'in_review', 'done'].entries(),
    async ([index, status]): Promise<void> => {
      const issueResponse = await request.post('http://127.0.0.1:4392/api/issues', {
        data: { projectId: project.id, title: `Chart issue ${index} ${suffix}` },
        headers,
      })
      expect(issueResponse.status(), await issueResponse.text()).toBe(HTTP_CREATED)
      const issue = await readAcceptanceJson(issueResponse, 'issue')
      if (status !== 'backlog') {
        const updated = await request.patch(`http://127.0.0.1:4392/api/issues/${issue.id}`, {
          data: { status },
          headers,
        })
        expect(updated.status(), await updated.text()).toBe(HTTP_OK)
      }
    },
  )
  const metricsResponse = await request.get(`http://127.0.0.1:4392/api/projects/${project.id}/flow-metrics`, {
    headers,
  })
  expect(metricsResponse.status(), await metricsResponse.text()).toBe(HTTP_OK)
  const metrics = await readAcceptanceJson(metricsResponse, 'metrics')
  expect(metrics.cfdOverTime.at(LATEST_SAMPLE_INDEX)).toMatchObject({
    backlogTodo: 1,
    done: 1,
    inProgress: 2,
    inReview: 1,
  })
  await testInfo.attach('chart-api-data', {
    body: JSON.stringify(metrics, undefined, JSON_INDENT),
    contentType: 'application/json',
  })
}

const chartBands = (chart: Locator): Locator => chart.locator('g[data-series] polygon')

const verifyRenderedBands = async (chart: Locator): Promise<void> => {
  expect(await chart.evaluate((element) => element.namespaceURI)).toBe('http://www.w3.org/2000/svg')
  const bands = chartBands(chart)
  await expect(bands).toHaveCount(CFD_BAND_COUNT)
  await runInOrder(await bands.all(), async (band): Promise<void> => {
    expect(await band.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(ZERO_PIXELS)
  })
}

const verifyRenderedChart = async (page: Page, testInfo: TestInfo, query: URLSearchParams): Promise<void> => {
  await page.reload()
  const chart = page.getByRole('img', { name: 'Cumulative flow', exact: true })
  await verifyRenderedBands(chart)
  const series = page.getByRole('img', { name: 'Throughput', exact: true }).locator('g[data-series] rect')
  await expect(series).not.toHaveCount(NO_MATCHES)
  await checkpoint(page, testInfo, 'charts-overview-filled-bands')

  // The accessible table exposes raw counts, not the cumulative edges of the shaded areas.
  await page.getByText('View time series', { exact: true }).click()
  const values = page.getByRole('table', { name: 'Cumulative flow by status', exact: true })
  await expect(values.getByRole('row').last().getByRole('cell')).toHaveText(['1', '2', '1', '1'])

  const band = chartBands(chart).last()
  const lightFill = await band.evaluate((element) => getComputedStyle(element).fill)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(async () => band.evaluate((element) => getComputedStyle(element).fill)).not.toBe(lightFill)
  await checkpoint(page, testInfo, 'charts-system-dark-theme')
  await page.emulateMedia({ colorScheme: 'light' })
  const metricsPageResponse = await page.goto(`/metrics?${query}`)
  expect(metricsPageResponse?.status()).toBe(HTTP_OK)
  const sharedChart = page.getByRole('img', { name: 'Cumulative flow', exact: true })
  await verifyRenderedBands(sharedChart)
  await checkpoint(page, testInfo, 'charts-metrics-shared-cfd')
}

export const verifyCharts = async (
  { request, page }: { request: APIRequestContext; page: Page },
  testInfo: TestInfo,
): Promise<void> => {
  const suffix = createFixtureSuffix().toUpperCase()
  const headers = { 'X-Workspace-Slug': 'projektor' }
  const created = await request.post('http://127.0.0.1:4392/api/projects', {
    data: { name: `Chart acceptance ${suffix}`, key: `C${suffix}` },
    headers,
  })
  expect(created.status(), await created.text()).toBe(HTTP_CREATED)
  const project = await readAcceptanceJson(created, 'project')
  const query = new URLSearchParams({ projectId: project.id, workspace: 'projektor' })
  const projectNavigationResponse = await page.goto(`/projects/view?${query}`)
  expect(projectNavigationResponse?.status()).toBe(HTTP_OK)
  await expect(page.getByText('No issues in this window yet', { exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Cumulative flow', exact: true })).toHaveCount(NO_MATCHES)
  await checkpoint(page, testInfo, 'charts-empty-no-zero-band')

  await seedChartMetrics({ request, project, suffix, headers, testInfo })
  await verifyRenderedChart(page, testInfo, query)
}
