import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'

import { HTTP_CREATED, HTTP_FORBIDDEN, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { HTTP_SEE_OTHER } from '@/effect-ui/issues/contract.ts'

import { hostPaths } from './host-paths.ts'
import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const api = 'http://127.0.0.1:4392/api'
const workspace = 'projektor'
const filename = 'meeting-notes.txt'
const contents = 'Wiki attachment contents – 会議メモ\n'
const sourceFile = hostPaths.join(import.meta.dirname, 'fixtures', filename)
const headers = { 'X-Workspace-Slug': workspace }

const createPage = async (request: APIRequestContext): Promise<string> => {
  const slug = `attachment-${createFixtureSuffix()}`
  const response = await request.post(`${api}/wiki`, { headers, data: { slug, title: slug, content: 'Wiki notes.' } })
  expect(response.status(), await response.text()).toBe(HTTP_CREATED)
  const created = await readAcceptanceJson(response, 'wiki')
  return `/wiki/${created.slug}?${new URLSearchParams({ workspace, scope: 'workspace' })}`
}

const uploadFromPicker = async (page: Page, path: string): Promise<void> => {
  const opened = await page.goto(path)
  expect(opened?.status()).toBe(HTTP_OK)
  const attachments = page.getByRole('region', { name: 'Wiki attachments' })
  await attachments.getByText('Attach file', { exact: true }).press('Enter')
  await attachments.getByLabel('File', { exact: true }).setInputFiles(sourceFile)
  const posted = page.waitForResponse((response) => response.request().method() === 'POST')
  await attachments.getByRole('button', { name: 'Upload file' }).press('Enter')
  const result = await posted
  expect(result.status()).toBe(HTTP_SEE_OTHER)
  await expect(page).toHaveURL(path)
}

test.describe('Wiki attachment forms', () => {
  test.use({ javaScriptEnabled: false })

  test('uploads and removes a file from its Wiki page with JavaScript disabled', async ({ page, request }) => {
    const path = await createPage(request)
    await uploadFromPicker(page, path)
    const attachments = page.getByRole('region', { name: 'Wiki attachments' })
    const download = attachments.getByRole('link', { name: filename })
    await expect(download).toBeVisible()
    const href = (await download.getAttribute('href')) ?? ''
    const stored = await page.request.get(href)
    expect({ status: stored.status(), bytes: await stored.text() }).toStrictEqual({ status: HTTP_OK, bytes: contents })

    const attachmentForm = attachments
      .locator('form')
      .filter({ has: page.getByRole('button', { name: `Remove ${filename}` }) })
    const action = (await attachmentForm.getAttribute('action')) ?? ''
    const attachmentId = await attachmentForm.locator('input[name="attachmentId"]').inputValue()
    const crossOrigin = await page.request.post(action, {
      headers: { Origin: 'https://other.example' },
      form: { attachmentId },
    })
    expect(crossOrigin.status()).toBe(HTTP_FORBIDDEN)

    await attachments.getByRole('button', { name: `Remove ${filename}` }).press('Enter')
    await expect(page).toHaveURL(path)
    await expect(download).not.toBeAttached()
    const removed = await page.request.get(href)
    expect(removed.status()).toBe(HTTP_NOT_FOUND)
  })
})
