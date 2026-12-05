import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'

import { HTTP_BAD_REQUEST, HTTP_CREATED, HTTP_NO_CONTENT, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const METHOD_NOT_ALLOWED = 405
const api = 'http://127.0.0.1:4392/api'

const createLogoWorkspace = async function createLogoWorkspace(
  request: APIRequestContext,
  slug: string,
): Promise<string> {
  const headers = { 'X-Workspace-Slug': slug }
  const workspace = await request.post(`${api}/workspaces`, { data: { name: slug, slug } })
  expect(workspace.status()).toBe(HTTP_CREATED)
  const project = await readAcceptanceJson(
    await request.post(`${api}/projects`, {
      data: { name: 'Brand project', key: 'LOGO' },
      headers,
    }),
    'project',
  )
  const issue = await readAcceptanceJson(
    await request.post(`${api}/issues`, {
      data: { projectId: project.id, title: 'Shared branding' },
      headers,
    }),
    'issue',
  )
  const share = await readAcceptanceJson(
    await request.post(`${api}/issues/${issue.id}/share`, { data: {}, headers }),
    'share',
  )
  return share.token
}

const expectLogo = async function expectLogo(page: Page, path: string, png: Buffer): Promise<void> {
  const response = await page.goto(path)
  expect(response?.status()).toBe(HTTP_OK)
  expect(await response?.body()).toEqual(png)
  await expect(page.locator('img')).toBeVisible()
  const head = await page.request.head(path)
  expect(head.status()).toBe(HTTP_NO_CONTENT)
  expect(head.headers()).toMatchObject({
    'cache-control': 'private, no-store',
    'content-type': 'image/png',
    'x-content-type-options': 'nosniff',
  })
  expect(await head.text()).toBe('')
}

test('serves the stored logo through the workspace and public share routes', async ({ page, request }) => {
  const slug = `logo-${createFixtureSuffix()}`
  const token = await createLogoWorkspace(request, slug)
  const workspacePath = `/api/workspaces/${slug}/brand/logo`
  await page.goto('/help')
  const png = await page.screenshot()
  const upload = await request.post(`${api}/workspaces/${slug}/brand/logo`, {
    headers: { 'X-Workspace-Slug': slug },
    multipart: { file: { name: 'brand.png', mimeType: 'image/png', buffer: png } },
  })
  expect(upload.status()).toBe(HTTP_CREATED)
  await expectLogo(page, workspacePath, png)
  await expectLogo(page, `/api/share/${token}/logo`, png)
})

test('keeps malformed logo addresses distinct from missing shares', async ({ page }) => {
  const rejected = await page.request.post('/api/share/%/logo')
  expect(rejected.status()).toBe(METHOD_NOT_ALLOWED)
  expect(rejected.headers().allow).toBe('GET, HEAD')
  const malformed = await page.goto('/api/share/%/logo')
  expect(malformed?.status()).toBe(HTTP_BAD_REQUEST)
  await expect(page.getByText('Invalid logo address.', { exact: false })).toBeVisible()
  const missing = await page.goto('/api/share/missing-logo-token/logo')
  expect(missing?.status()).toBe(HTTP_NOT_FOUND)
})
