import { expect, test } from '@playwright/test'
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test'
import { Schema } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'

import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const api = 'http://127.0.0.1:4392/api'
const workspace = 'projektor'
const headers = { 'X-Workspace-Slug': workspace }
const childCount = 16
const widerViewport = { width: 960, height: 600 }
const parentTitle = 'Wiki drawer parent'
const childTitle = 'Wiki drawer child'
const CreatedWiki = ApiResults.apiCreateWikiPage
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- An HTTP JSON response has no trusted encoded type.
const decodeCreatedWiki = Schema.decodeUnknownEffect(CreatedWiki)

const openWiki = async (page: Page, request: APIRequestContext): Promise<void> => {
  const suffix = createFixtureSuffix()
  const created = await request.post(`${api}/projects`, {
    headers,
    data: { name: `Wiki drawer ${suffix}`, key: `W${suffix.toUpperCase()}` },
  })
  expect(created.status(), await created.text()).toBe(HTTP_CREATED)
  const { id: projectId } = await readAcceptanceJson(created, 'project')
  const create = async (title: string, slug: string, parentId?: string): Promise<typeof CreatedWiki.Type> => {
    const response = await request.post(`${api}/wiki`, {
      headers,
      data: { projectId, parentId, slug, title, content: 'Read from the persisted Wiki.' },
    })
    expect(response.status(), await response.text()).toBe(HTTP_CREATED)
    const body: unknown = await response.json()
    return runTestEffect(decodeCreatedWiki(body))
  }
  const parent = await create(parentTitle, `drawer-${suffix}`)
  await runInOrder(
    Array.from({ length: childCount }, (_entry, index) => index),
    async (index) => {
      await create(`${childTitle} ${index}`, `drawer-${suffix}-${index}`, parent.id)
    },
  )
  const response = await page.goto(`/wiki/${parent.slug}?${new URLSearchParams({ workspace, projectId })}`)
  expect(response?.status()).toBe(HTTP_OK)
  await expect(page.getByRole('heading', { name: parentTitle })).toBeVisible()
}

const wikiPages = (page: Page): Locator => page.getByRole('navigation', { name: 'Wiki pages' })
const pagesButton = (page: Page): Locator => page.getByRole('button', { name: 'Pages', exact: true })

const expectDrawerWithinViewport = async (page: Page): Promise<void> => {
  const drawer = await wikiPages(page).boundingBox()
  const header = await page.getByRole('banner').boundingBox()
  const viewport = page.viewportSize()
  expect(drawer && header && viewport).toBeTruthy()
  if (drawer && header && viewport) {
    expect(drawer.y).toBeGreaterThanOrEqual(header.y + header.height)
    expect(drawer.y + drawer.height).toBeLessThanOrEqual(viewport.height)
    expect(drawer.x + drawer.width).toBeLessThan(viewport.width)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport?.width)
}

const expectDrawerScroll = async (page: Page, navigation: Locator): Promise<void> => {
  const scrollOffset = await page.evaluate(() => window.scrollY)
  const before = await navigation.evaluate((element) => element.scrollTop)
  const children = navigation.getByRole('link', { name: /^Wiki drawer child [0-9]+$/u })
  await expect(children).toHaveCount(childCount)
  await children.last().focus()
  await expect.poll(async () => navigation.evaluate((element) => element.scrollTop)).toBeGreaterThan(before)
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollOffset)
}

const verifyKeyboard = async (page: Page, info: TestInfo): Promise<void> => {
  const trigger = pagesButton(page)
  const navigation = wikiPages(page)
  const search = navigation.getByRole('searchbox', { name: 'Search wiki pages' })
  await expect(navigation).toBeHidden()
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(navigation).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(search).toBeFocused()
  await expectDrawerWithinViewport(page)
  await page.screenshot({ path: info.outputPath('wiki-drawer-open.png') })
  await expectDrawerScroll(page, navigation)
  await page.keyboard.press('Escape')
  await expect(navigation).toBeHidden()
  await expect(trigger).toBeFocused()
}

const verifyTouch = async (page: Page): Promise<void> => {
  const trigger = pagesButton(page)
  const navigation = wikiPages(page)
  await trigger.tap()
  await page.getByRole('button', { name: 'Close Wiki pages' }).tap()
  await expect(navigation).toBeHidden()
  await expect(trigger).toBeFocused()

  await trigger.tap()
  const home = page.getByRole('banner').getByRole('link', { name: 'Projektor' })
  await home.tap()
  await expect(page).toHaveURL('/')
}

const verifyResize = async (page: Page): Promise<void> => {
  const original = page.viewportSize()
  expect(original).toBeTruthy()
  if (original) {
    await pagesButton(page).tap()
    await page.setViewportSize(widerViewport)
    await expectDrawerWithinViewport(page)
    const dismiss = page.getByRole('button', { name: 'Close Wiki pages' })
    await dismiss.tap()
    await expect(dismiss).toBeHidden()
    await expect(wikiPages(page)).toBeVisible()
    await page.setViewportSize(original)
    await expect(wikiPages(page)).toBeHidden()
  }
}

test.describe('Wiki page navigation without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('desktop shows the page tree and follows a nested page link', async ({ page, request }, info) => {
    test.skip(info.project.name !== 'desktop', 'Desktop shows a persistent tree instead of a Pages disclosure')
    await openWiki(page, request)
    await expect(pagesButton(page)).toBeHidden()
    const navigation = wikiPages(page)
    await expect(navigation.getByRole('link', { name: parentTitle })).toHaveAttribute('aria-current', 'page')
    const child = navigation.getByRole('link', { name: `${childTitle} 0`, exact: true })
    await expect(child).toBeVisible()
    await child.click()
    await expect(page.getByRole('heading', { name: `${childTitle} 0` })).toBeVisible()
    await expect(child).toHaveAttribute('aria-current', 'page')
  })

  test('mobile opens, scrolls and dismisses the drawer without blocking the header', async ({
    page,
    request,
  }, info) => {
    test.skip(info.project.name !== 'mobile', 'Mobile has a Pages disclosure')
    await openWiki(page, request)
    await verifyKeyboard(page, info)
    await verifyResize(page)
    await verifyTouch(page)
  })
})

test('mobile with JavaScript enabled preserves native Wiki drawer operation', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'mobile', 'Mobile has a Pages disclosure')
  await openWiki(page, request)
  await verifyKeyboard(page, info)
  await verifyTouch(page)
})
