// oxlint-disable-next-line rules/no-node-imports -- Playwright uses native filesystem access for the acceptance artifacts.
import { writeFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'
import { Data, Iterable, Predicate } from 'effect'

export const BrowserGeometryError = Data.TaggedError('BrowserGeometryError')<Readonly<{ message: string }>>

const JSON_INDENT = 2
const ZERO_PIXELS = 0
const DECIMAL_PIXEL_PRECISION = 1
const WHOLE_PIXEL_PRECISION = 0

interface BrowserAudit {
  pageErrors: string[]
  consoleErrors: string[]
  directApiRequests: { url: string; method: string; resourceType: string }[]
  checkpoints: {
    name: string
    url: string
    innerWidth: number
    documentWidth: number
    viewportWidth: number
    layout: {
      gap: number | null
      gutter: number | null
      sidebarBorder: string | null
      themeBorder: string | null
      tables: { width: number; rowWidth: number | null; display: string; wrap: string }[]
    }
  }[]
}
const pageAudits = new WeakMap<Page, BrowserAudit>()
const testAudits = new Map<string, BrowserAudit[]>()

export const observeBrowser = function observeBrowser(page: Page, testInfo: TestInfo): BrowserAudit {
  const existing = pageAudits.get(page)
  if (existing) {
    return existing
  }
  const audit: BrowserAudit = {
    pageErrors: [],
    consoleErrors: [],
    directApiRequests: [],
    checkpoints: [],
  }
  pageAudits.set(page, audit)
  const audits = testAudits.get(testInfo.testId) ?? []
  audits.push(audit)
  testAudits.set(testInfo.testId, audits)
  page.on('pageerror', (error) => audit.pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') {
      audit.consoleErrors.push(message.text())
    }
  })
  page.on('request', (request) => {
    if (['fetch', 'xhr'].includes(request.resourceType()) && new URL(request.url()).pathname.startsWith('/api/')) {
      audit.directApiRequests.push({
        url: request.url(),
        method: request.method(),
        resourceType: request.resourceType(),
      })
    }
  })
  return audit
}

export const waitForViewTransitions = async function waitForViewTransitions(): Promise<void> {
  if (document.activeViewTransition) {
    await document.activeViewTransition.finished
    await waitForViewTransitions()
  }
}

const verifyCheckpointLayout = (layout: BrowserAudit['checkpoints'][number]['layout'], name: string): void => {
  if (Predicate.isNotNullish(layout.gap)) {
    expect(layout.gutter, `${name}: page gutter must be positive`).toBeGreaterThan(ZERO_PIXELS)
    expect(layout.gutter, `${name}: content must not touch the project navigation border`).toBeCloseTo(
      layout.gap,
      DECIMAL_PIXEL_PRECISION,
    )
  }
  if (Predicate.isNotNullish(layout.sidebarBorder)) {
    expect(layout.sidebarBorder, `${name}: sidebar divider must use the theme border color`).toBe(layout.themeBorder)
  }
  Iterable.forEach(layout.tables, (table) => {
    expect(table.display, `${name}: Markdown must preserve native table layout`).toBe('table')
    expect(table.wrap, `${name}: wide table cells must not collapse into single-letter columns`).toBe('normal')
    if (Predicate.isNotNullish(table.rowWidth)) {
      expect(table.rowWidth, `${name}: Markdown rows must fill the table`).toBeCloseTo(
        table.width,
        WHOLE_PIXEL_PRECISION,
      )
    }
  })
}

export const checkpoint = async function checkpoint(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.evaluate(waitForViewTransitions)
  if (new URL(page.url()).pathname === '/settings/groups') {
    await expect(page.getByRole('heading', { level: 1, name: 'Groups' })).toBeVisible()
    await expect(page.getByText(/Groups grant members access to projects/u)).toBeVisible()
  }
  const dimensions = await page.evaluate(() => ({
    innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }))
  const viewportWidth = page.viewportSize()?.width
  expect(viewportWidth, 'Acceptance viewport must be explicit').toBeDefined()
  if (Predicate.isNullish(viewportWidth)) {
    throw new BrowserGeometryError({ message: 'Acceptance viewport must be explicit.' })
  }
  const layout = await page.evaluate(() => {
    const content = document.querySelector<HTMLElement>('.projektor-page-content')
    const nav = content?.querySelector<HTMLElement>(':scope > .projektor-project-nav')
    const pageContent = nav?.nextElementSibling
    const collapsedSidebarWidth = 0
    const sidebar = document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')
    const topbar = document.querySelector<HTMLElement>('.projektor-topbar')
    return {
      gap:
        nav && pageContent && !Object.hasOwn(content?.dataset ?? {}, 'fullBleed')
          ? pageContent.getBoundingClientRect().top - nav.getBoundingClientRect().bottom
          : // oxlint-disable-next-line unicorn/no-null -- The audit records a null gap when the project navigation has no measurable sibling.
            null,
      // oxlint-disable-next-line unicorn/prefer-number-coercion, unicorn/no-null -- Parse CSS pixel lengths and record JSON null when the content element is missing.
      gutter: content ? Number.parseFloat(getComputedStyle(content).paddingTop) : null,
      sidebarBorder:
        sidebar && sidebar.getBoundingClientRect().width > collapsedSidebarWidth
          ? getComputedStyle(sidebar).borderRightColor
          : // oxlint-disable-next-line unicorn/no-null -- The audit includes a null sidebar border for collapsed or absent sidebars.
            null,
      // oxlint-disable-next-line unicorn/no-null -- The audit includes a null theme border when there is no top bar.
      themeBorder: topbar ? getComputedStyle(topbar).borderBottomColor : null,
      tables: [...document.querySelectorAll('.markdown-content table')].map((table) => ({
        width: table.getBoundingClientRect().width,
        // oxlint-disable-next-line unicorn/no-null -- The audit represents a missing table body width as JSON null.
        rowWidth: table.querySelector('tbody')?.getBoundingClientRect().width ?? null,
        display: getComputedStyle(table).display,
        wrap: getComputedStyle(table).overflowWrap,
      })),
    }
  })
  verifyCheckpointLayout(layout, name)
  observeBrowser(page, testInfo).checkpoints.push({
    name,
    url: page.url(),
    ...dimensions,
    viewportWidth,
    layout,
  })
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true })
  expect(dimensions.documentWidth, `${name}: document must fit viewport`).toBeLessThanOrEqual(dimensions.innerWidth)
  expect(dimensions.innerWidth, `${name}: layout viewport must not expand`).toBeLessThanOrEqual(viewportWidth)
  expect(dimensions.documentWidth, `${name}: document must fit configured viewport`).toBeLessThanOrEqual(viewportWidth)
}

export const registerBrowserAudit = (): void => {
  test.beforeEach(({ page }, testInfo) => {
    observeBrowser(page, testInfo)
  })

  test.afterEach(async ({ page }, testInfo) => {
    observeBrowser(page, testInfo)
    const audits = testAudits.get(testInfo.testId) ?? []
    const path = testInfo.outputPath('browser-audit.json')
    await writeFile(path, JSON.stringify({ project: testInfo.project.name, audits }, undefined, JSON_INDENT))
    await testInfo.attach('browser-audit', { path, contentType: 'application/json' })
    testAudits.delete(testInfo.testId)
    Iterable.forEach(audits, (audit) => {
      expect(audit.pageErrors, 'Browser pageerror including hydration').toEqual([])
      expect(audit.consoleErrors, 'Browser console.error including hydration').toEqual([])
      expect(audit.directApiRequests, 'Browser must not use direct /api fetch or XHR').toEqual([])
    })
  })
}
export const assertShell = async function assertShell(page: Page): Promise<void> {
  await expect(page.locator('main#main-content')).toBeVisible()
  await expect(page.getByRole('link', { name: /(?-i:[sS][kK])ip to (?:main )?content/iu })).toBeAttached()
  await expect(page.getByRole('button', { name: /^Account(?::|$)/u })).toBeVisible()
  const menu = page.locator('header.projektor-topbar').getByRole('button', { exact: true, name: 'Toggle Sidebar' })
  if (await menu.isVisible()) {
    await menu.click()
    await expect(page.getByRole('list', { exact: true, name: 'Primary navigation' })).toBeVisible()
    const modal = await page.locator('[data-slot="sidebar"][data-mobile="true"]').evaluate((element) => ({
      top: element.getBoundingClientRect().top,
      height: element.getBoundingClientRect().height,
      viewportHeight: innerHeight,
    }))
    expect(modal.top).toBeCloseTo(ZERO_PIXELS, WHOLE_PIXEL_PRECISION)
    expect(modal.height).toBeCloseTo(modal.viewportHeight, WHOLE_PIXEL_PRECISION)
    await page.keyboard.press('Escape')
    await expect(menu).toBeFocused()
  } else {
    await expect(page.getByRole('list', { exact: true, name: 'Primary navigation' })).toBeVisible()
  }
  await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}
