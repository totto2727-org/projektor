import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import { Predicate } from 'effect'

import { HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const apiOrigin = 'http://127.0.0.1:4392'
const deploymentOrigin = 'http://127.0.0.1:4393'
const projectName = 'Native Worker project'
const projectKey = 'NATIVE'
const HTTP_SEE_OTHER = 303
const SSR_ROUTES = [
  ['/projects/view', projectName],
  ['/issues', 'Issues'],
  ['/my-issues', 'My Issues'],
  ['/wiki', 'Wiki'],
  ['/metrics', 'Metrics'],
  ['/feedback', 'Feedback'],
  ['/sprints', 'Sprints'],
  ['/epics', 'Epics'],
  ['/settings/groups', 'Groups'],
  ['/settings/tokens', 'Connect Claude Code'],
] as const
const PUBLIC_ASSETS = ['/favicon.svg', '/icon-192.png', '/fonts/IBMPlexSans-Variable.woff2', '/manifest.json']

const createProject = async (request: APIRequestContext): Promise<{ workspace: string; projectId: string }> => {
  const workspace = `native-${createFixtureSuffix()}`
  const createdWorkspace = await request.post(`${apiOrigin}/api/workspaces`, {
    data: { name: 'Native Worker workspace', slug: workspace },
  })
  expect(createdWorkspace.status()).toBe(HTTP_CREATED)
  const createdProject = await request.post(`${apiOrigin}/api/projects`, {
    data: { name: projectName, key: projectKey },
    headers: { 'X-Workspace-Slug': workspace },
  })
  expect(createdProject.status()).toBe(HTTP_CREATED)
  const { id } = await readAcceptanceJson(createdProject, 'project')
  return { workspace, projectId: id }
}

test('native Worker Help and session boundary work without JavaScript', async ({ browser, request }) => {
  const health = await request.get(`${apiOrigin}/health`)
  expect(health.status()).toBe(HTTP_OK)
  const context = await browser.newContext({ baseURL: deploymentOrigin, javaScriptEnabled: false })
  try {
    const page = await context.newPage()
    const help = await page.goto('/help')
    expect(help?.status()).toBe(HTTP_OK)
    await expect(page.getByRole('heading', { name: 'Getting started' })).toBeVisible()
    await expect(page.locator('form')).toHaveAttribute('action', '/auth/session')
    const crossSite = await request.post('/auth/session', {
      headers: { Origin: 'https://other.example' },
      form: { action: 'login' },
    })
    expect(crossSite.status()).toBe(HTTP_FORBIDDEN)
    const sameSite = await request.post('/auth/session', {
      headers: { Origin: deploymentOrigin },
      form: { action: 'login', redirect_url: '/help' },
      maxRedirects: 0,
    })
    expect(sameSite.status()).toBe(HTTP_SEE_OTHER)
    expect(sameSite.headers().location).toBe('/auth/login?redirect_url=%2Fhelp')
  } finally {
    await context.close()
  }
})

test('native project catalog hydrates existing server nodes without losing focus', async ({ page, request }, info) => {
  const { workspace, projectId } = await createProject(request)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const gate = Promise.withResolvers<undefined>()
  await page.route('**/assets/*.js', async (route) => {
    await gate.promise
    await route.continue()
  })
  const filter = page.getByRole('searchbox')
  const link = page.getByRole('link', { name: projectName })
  const original = await (async () => {
    try {
      await page.goto(`/?${new URLSearchParams({ workspace })}`, { waitUntil: 'commit' })
      await expect(link).toHaveAttribute('href', new RegExp(projectId, 'u'))
      const node = await filter.elementHandle()
      await filter.focus()
      return node
    } finally {
      gate.resolve(undefined)
    }
  })()
  await expect(page.locator('#projektor-app')).toHaveAttribute('data-projektor-hydrated', '')
  expect(await filter.evaluate((element, before) => element === before, original)).toBe(true)
  await expect(filter).toBeFocused()
  await filter.fill('No matching project')
  await expect(link).not.toBeVisible()
  await filter.fill(projectKey)
  await expect(link).toBeVisible()
  expect(errors).toStrictEqual([])
  await page.screenshot({ path: info.outputPath('native-project-catalog.png'), fullPage: true })
})

const verifyProjectRoutes = async (page: Page, query: URLSearchParams): Promise<void> => {
  await runInOrder(SSR_ROUTES, async ([path, heading]) => {
    const response = await page.goto(`${path}?${query}`)
    expect(response?.status(), path).toBe(HTTP_OK)
    await expect(page.getByRole('heading', { name: heading, exact: true, level: 1 })).toBeVisible()
  })
}

const verifyAssets = async (page: Page, request: APIRequestContext): Promise<void> => {
  const stylesheet = await page.locator('link[rel=stylesheet]').getAttribute('href')
  expect(stylesheet).toMatch(/^\/assets\/.+\.css$/u)
  if (Predicate.isNotNullish(stylesheet)) {
    const css = await request.get(stylesheet)
    expect(css.status()).toBe(HTTP_OK)
  }
  await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('font-weight', '700')
  await Promise.all(
    PUBLIC_ASSETS.map(async (path) => {
      const [get, head] = await Promise.all([request.get(path), request.head(path)])
      expect(get.status(), path).toBe(HTTP_OK)
      expect(head.status(), path).toBe(HTTP_OK)
      expect(await head.text(), path).toBe('')
    }),
  )
}

test('native project routes and Vite assets use the real Core and asset bindings without JavaScript', async ({
  browser,
  request,
}) => {
  const selection = await createProject(request)
  const context = await browser.newContext({ baseURL: deploymentOrigin, javaScriptEnabled: false })
  try {
    const page = await context.newPage()
    await verifyProjectRoutes(page, new URLSearchParams(selection))
    const missingShare = await request.get('/share/nonexistent')
    expect(missingShare.status()).toBe(HTTP_NOT_FOUND)
    await verifyAssets(page, request)
  } finally {
    await context.close()
  }
})
