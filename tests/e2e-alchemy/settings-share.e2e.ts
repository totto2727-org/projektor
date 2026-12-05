import { expect, test } from '@playwright/test'
import type { APIRequestContext, Locator, Page, Response } from '@playwright/test'
import { Schema } from 'effect'

import { ApiResults } from '#contracts/api-results.ts'
import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const HTTP_SEE_OTHER = 303
const NO_MATCHES = 0
const api = 'http://127.0.0.1:4392/api'
const internalValue = 'Internal share fixture'
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The HTTP response JSON has no trusted input type.
const readSavedFields = Schema.decodeUnknownEffect(
  Schema.Struct({ customFields: ApiResults.apiGetIssue.fields.customFields }),
)

test.use({ javaScriptEnabled: false })

const createWorkspace = async (request: APIRequestContext, prefix: string): Promise<string> => {
  const slug = `${prefix}-${createFixtureSuffix()}`
  const response = await request.post(`${api}/workspaces`, { data: { name: slug, slug } })
  expect(response.status(), await response.text()).toBe(HTTP_CREATED)
  return slug
}

const submit = async (button: Locator, path: string): Promise<Response> => {
  const posted = button.page().waitForResponse((response) => {
    const request = response.request()
    return new URL(request.url()).pathname === path && request.method() === 'POST' && request.isNavigationRequest()
  })
  await button.click()
  const response = await posted
  const headers = await response.request().allHeaders()
  expect(headers.origin).toBe(new URL(response.url()).origin)
  return response
}

const createAndRevealToken = async (page: Page, listPath: string, tokenName: string): Promise<string> => {
  await page.goto(listPath)
  const create = page.getByRole('form', { name: 'Create an API token' })
  const name = create.getByLabel('Name (required)')
  await expect(name).toHaveJSProperty('required', true)
  await name.fill(`  ${tokenName}  `)
  await create.getByLabel('Read and write').check()
  await create.getByLabel('Expires in (days)').fill('30')
  const created = await submit(create.getByRole('button', { name: 'Create token' }), '/settings/tokens/create')
  expect(created.status()).toBe(HTTP_CREATED)
  expect(created.headers()).toMatchObject({ 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' })
  const code = page.getByRole('main').locator('code')
  await expect(code).toHaveText(/^pk_[\da-f]{64}$/u)
  const secret = (await code.textContent()) ?? ''
  await expect(page.locator('#state')).not.toContainText(secret)
  const back = page.getByRole('link', { name: 'Return to API tokens' })
  await expect(back).toHaveAttribute('href', listPath)
  await back.click()
  return secret
}

test('creates and revokes a workspace token through ordinary HTML forms', async ({ page, request }) => {
  const slug = await createWorkspace(request, 'settings')
  const listPath = `/settings/tokens?workspace=${slug}`
  const tokenName = 'Acceptance <b>token</b>'
  const secret = await createAndRevealToken(page, listPath, tokenName)
  const heading = page.getByRole('heading', { level: 4, name: tokenName, exact: true })
  const row = page.getByRole('listitem').filter({ has: heading })
  await expect(row).toContainText('Read + Write')
  await expect(heading.locator('b')).toHaveCount(NO_MATCHES)
  await expect(page.locator('body')).not.toContainText(secret)
  await row.locator('summary').click()
  await row.getByLabel('Confirm revocation').check()
  const revoked = await submit(row.getByRole('button', { name: 'Revoke token' }), '/settings/tokens/revoke')
  expect(revoked.status()).toBe(HTTP_SEE_OTHER)
  expect(revoked.headers().location).toBe(listPath)
  await expect(page).toHaveURL(listPath)
  await expect(heading).toHaveCount(NO_MATCHES)
})

const shareBody = `Complete **SSR body**.

| Column | Value |
| --- | --- |
| One | Two |

\`\`\`mermaid
graph TD; A-->B
\`\`\``

const createShare = async (request: APIRequestContext, slug: string, title: string): Promise<string> => {
  const headers = { 'X-Workspace-Slug': slug }
  const branded = await request.patch(`${api}/workspaces/${slug}/brand`, {
    data: { displayName: 'Acceptance share', accent: '#123456', fontUrl: 'https://example.test/font.css' },
    headers,
  })
  expect(branded.status(), await branded.text()).toBe(HTTP_OK)
  const field = await request.post(`${api}/custom-fields`, {
    data: { key: 'private_notes', label: 'Private notes', type: 'text' },
    headers,
  })
  expect(field.status(), await field.text()).toBe(HTTP_CREATED)
  const projectResponse = await request.post(`${api}/projects`, { data: { name: 'Demo', key: 'DEMO' }, headers })
  const project = await readAcceptanceJson(projectResponse, 'project')
  const issueResponse = await request.post(`${api}/issues`, {
    data: {
      projectId: project.id,
      title,
      body: shareBody,
      customFields: { private_notes: internalValue },
    },
    headers,
  })
  const issue = await readAcceptanceJson(issueResponse, 'issue')
  const saved = await request.get(`${api}/issues/${issue.id}`, { headers })
  expect(saved.status(), await saved.text()).toBe(HTTP_OK)
  const stored: unknown = await saved.json()
  const { customFields } = await runTestEffect(readSavedFields(stored))
  expect(customFields.find(({ key }) => key === 'private_notes')?.value).toBe(internalValue)
  const shared = await request.post(`${api}/issues/${issue.id}/share`, { data: {}, headers })
  const { token } = await readAcceptanceJson(shared, 'share')
  return token
}

test('renders shared markdown and branding without disclosing internal fields', async ({ page, request }) => {
  const slug = await createWorkspace(request, 'share')
  const title = 'Public acceptance issue'
  const token = await createShare(request, slug, title)
  const response = await page.goto(`/share/${token}?token=ignored`)
  expect(response?.status()).toBe(HTTP_OK)
  await expect(page).toHaveTitle('Shared Issue - Acceptance share')
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await expect(page.locator('article header')).toContainText('Demo (DEMO)')
  const description = page.locator('#shared-issue-description')
  await expect(description.locator('strong')).toHaveText('SSR body')
  await expect(description.locator('table tbody td:last-child')).toHaveText('Two')
  await expect(description.locator('.mermaid')).toBeVisible()
  await expect(page.locator('dl dd')).toHaveCount(NO_MATCHES)
  await expect(page.locator('body')).not.toContainText(internalValue)
  await expect(page.getByRole('link', { name: 'Sign in to collaborate →' })).toHaveAttribute('href', '/')
  await expect(page.getByRole('main')).toHaveAttribute('style', /#123456/u)
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow')
  await expect(page.locator('script[src], script[type="module"], link[rel="stylesheet"]')).toHaveCount(NO_MATCHES)
})
