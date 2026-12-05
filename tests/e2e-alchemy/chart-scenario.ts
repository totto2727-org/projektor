import { expect } from '@playwright/test'
import type { Locator, APIRequestContext, Page, TestInfo } from '@playwright/test'

import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { checkpoint, assertShell } from './browser-audit.ts'
import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const JSON_INDENT = 2

const NO_MATCHES = 0

const ZERO_PIXELS = 0

const WHOLE_PIXEL_PRECISION = 0

const LATEST_SAMPLE_INDEX = -1

const CFD_BAND_COUNT = 4

const WIKI_DRAWER_SCROLL_PX = 300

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

const assertHeaderLayer = async (page: Page, testInfo: TestInfo): Promise<void> => {
  const layers = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>('.projektor-topbar')
    const overlay = document.querySelector<HTMLElement>('.wiki-drawer-overlay-open')
    const sidebar = document.querySelector<HTMLElement>('.wiki-sidebar-open')
    if (!header || !overlay || !sidebar) {
      throw new DOMException('Expected the wiki drawer, overlay and top bar', 'NotFoundError')
    }
    const midpointDivisor = 2
    const rect = header.getBoundingClientRect()
    return {
      headerBottom: rect.bottom,
      overlayTop: overlay.getBoundingClientRect().top,
      drawerTop: sidebar.getBoundingClientRect().top,
      headerZ: Number(getComputedStyle(header).zIndex),
      overlayZ: Number(getComputedStyle(overlay).zIndex),
      drawerZ: Number(getComputedStyle(sidebar).zIndex),
      headerHit: Boolean(
        document
          .elementFromPoint(rect.left + rect.width / midpointDivisor, rect.top + rect.height / midpointDivisor)
          ?.closest('.projektor-topbar'),
      ),
    }
  })
  expect(layers.overlayTop).toBeCloseTo(layers.headerBottom, WHOLE_PIXEL_PRECISION)
  expect(layers.drawerTop).toBeCloseTo(layers.headerBottom, WHOLE_PIXEL_PRECISION)
  expect(layers.headerZ).toBeGreaterThan(layers.drawerZ)
  expect(layers.headerZ).toBeGreaterThan(layers.overlayZ)
  expect(layers.headerHit).toBe(true)
  await testInfo.attach('wiki-layer-observation', { body: JSON.stringify(layers), contentType: 'application/json' })
}

const verifyMobileDrawer = async (page: Page, testInfo: TestInfo): Promise<void> => {
  const trigger = page.getByRole('button', { exact: true, name: 'Pages' })
  const drawer = page.locator('.wiki-sidebar.wiki-sidebar-open')
  const backdrop = page.locator('.wiki-drawer-overlay-open')
  await trigger.click()
  await expect(drawer).toBeVisible()

  await assertHeaderLayer(page, testInfo)
  await checkpoint(page, testInfo, 'wiki-drawer-header-in-front')
  await page.mouse.wheel(ZERO_PIXELS, WIKI_DRAWER_SCROLL_PX)
  await assertHeaderLayer(page, testInfo)
  await page.keyboard.press('Escape')
  await expect(drawer).toHaveCount(NO_MATCHES)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(drawer).toBeVisible()
  await backdrop.click({ position: { x: 350, y: 100 } })
  await expect(drawer).toHaveCount(NO_MATCHES)
  await checkpoint(page, testInfo, 'wiki-drawer-backdrop-close')
  await assertShell(page)
}

const verifyWikiDrawer = async ({
  page,
  query,
  suffix,
  testInfo,
}: {
  page: Page
  query: URLSearchParams
  suffix: string
  testInfo: TestInfo
}): Promise<void> => {
  const wikiPageResponse = await page.goto(`/wiki/drawer-${suffix.toLowerCase()}?${query}`)
  expect(wikiPageResponse?.status()).toBe(HTTP_OK)
  if (testInfo.project.name === 'mobile') {
    await verifyMobileDrawer(page, testInfo)
  }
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

export const verifyDrawer = async (
  { request, page }: { request: APIRequestContext; page: Page },
  testInfo: TestInfo,
): Promise<void> => {
  const suffix = createFixtureSuffix().toUpperCase()
  const headers = { 'X-Workspace-Slug': 'projektor' }
  const query = new URLSearchParams({ scope: 'workspace', workspace: 'projektor' })
  const wikiResponse = await request.post('http://127.0.0.1:4392/api/wiki', {
    data: {
      title: `Drawer acceptance ${suffix}`,
      slug: `drawer-${suffix.toLowerCase()}`,
      content: Array.from(
        { length: 30 },
        (_value, index) => `## Section ${index}\n\nScrollable persisted page content.`,
      ).join('\n\n'),
    },
    headers,
  })
  expect(wikiResponse.status(), await wikiResponse.text()).toBe(HTTP_CREATED)
  await verifyWikiDrawer({ page, query, suffix, testInfo })
}
