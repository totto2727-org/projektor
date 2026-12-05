import { NodeFileSystem } from '@effect/platform-node'
import { expect } from '@playwright/test'
import type { Locator, Browser, APIRequestContext, Page, TestInfo } from '@playwright/test'
import { Effect, FileSystem } from 'effect'

import { HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { observeBrowser, checkpoint, assertShell } from './browser-audit.ts'
import { ATTACHMENT_FIXTURE_BYTES, createFixtureSuffix, textAttachment } from './reader-fixtures.ts'

const NO_MATCHES = 0

const SINGLE_MATCH = 1

const SEE_OTHER_STATUS = 303

const submitNativeForm = async (button: Locator): Promise<void> => {
  const page = button.page()
  const posted = page.waitForResponse((response) => {
    const request = response.request()
    return request.isNavigationRequest() && request.method() === 'POST'
  })
  await button.click()
  const response = await posted
  expect(response.status()).toBe(SEE_OTHER_STATUS)
  const { location } = response.headers()
  expect(location).toBeTruthy()
  await expect(page).toHaveURL(new URL(location, response.url()).href)
}

export const verifyColdHtml = async (
  { browser, baseURL }: { browser: Browser; baseURL: string | undefined },
  testInfo: TestInfo,
): Promise<void> => {
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    viewport: testInfo.project.name === 'mobile' ? { height: 851, width: 393 } : { height: 1000, width: 1440 },
  })
  try {
    const page = await context.newPage()
    observeBrowser(page, testInfo)
    const response = await page.goto('/?workspace=projektor')
    expect(response?.status()).toBe(HTTP_OK)
    expect(response?.headers()['cache-control']).toMatch(/private/u)
    await expect(page.getByRole('main')).toBeVisible()
    await expect(page.getByRole('heading', { exact: true, name: 'Projects' })).toBeVisible()
    await assertShell(page)
    const skip = page.getByRole('banner').getByRole('link', { exact: true, name: 'Skip to content' })
    await skip.press('Enter')
    await expect(page.locator('#projektor-app')).toBeFocused()
    await expect(page.getByText('temporarily unavailable').or(page.getByText('session has expired'))).toHaveCount(
      NO_MATCHES,
    )
    await checkpoint(page, testInfo, 'initial-no-js')
  } finally {
    await context.close()
  }
}

const createProjectFromList = async ({
  page,
  testInfo,
  projectName,
  projectKey,
}: {
  page: Page
  testInfo: TestInfo
  projectName: string
  projectKey: string
}): Promise<string> => {
  await page.goto('/?workspace=projektor')
  await assertShell(page)
  await checkpoint(page, testInfo, 'initial-shell')
  // Native <details> remains operable without depending on CSS/component internals.
  await page.getByText('New project', { exact: true }).click()
  await page.getByRole('textbox', { exact: true, name: 'Name' }).fill(projectName)
  await page.getByRole('textbox', { name: /^Key/u }).fill(projectKey)
  await checkpoint(page, testInfo, 'native-project-form')
  await submitNativeForm(page.getByRole('button', { exact: true, name: 'Create project' }))
  await expect(page.getByRole('heading', { exact: true, level: 1, name: projectName })).toBeVisible()
  await expect(page).toHaveURL(
    (url) =>
      url.pathname.startsWith('/projects/view/') &&
      url.searchParams.get('workspace') === 'projektor' &&
      url.searchParams.has('projectId'),
  )
  const createdUrl = page.url()
  await checkpoint(page, testInfo, 'project-created-detail')
  await page.goto('/?workspace=projektor')
  const projectLink = page.getByRole('link').filter({ hasText: projectName })
  await expect(projectLink).toHaveCount(SINGLE_MATCH)
  await checkpoint(page, testInfo, 'project-created-canonical-list')
  await projectLink.click()
  await expect(page).toHaveURL(createdUrl)
  const projectUrl = page.url()
  return projectUrl
}

const openNewIssueFromProject = async (page: Page, testInfo: TestInfo): Promise<string> => {
  const sections = page.getByRole('navigation', { name: 'Project' })
  await sections.getByRole('link', { exact: true, name: 'Issues' }).click()
  await expect(page).toHaveURL((url) => url.pathname === '/issues')
  const issuesUrl = page.url()
  expect(new URL(issuesUrl).searchParams.get('workspace')).toBe('projektor')
  expect(new URL(issuesUrl).searchParams.get('projectId')).toBeTruthy()
  await checkpoint(page, testInfo, 'project-scoped-issues')
  await page.getByText('New issue', { exact: true }).click()
  return issuesUrl
}

const createIssueFromForm = async (page: Page, issueTitle: string, testInfo: TestInfo): Promise<void> => {
  const form = page.getByRole('group').filter({ hasText: 'New issue' })
  await expect(form).toBeVisible()
  await form.getByRole('textbox', { name: 'Title', exact: true }).fill(issueTitle)
  await checkpoint(page, testInfo, 'native-issue-form')
  const issuesUrl = page.url()
  await submitNativeForm(form.getByRole('button', { exact: true, name: 'Create issue' }))
  await expect(page.getByRole('heading', { exact: true, name: issueTitle })).toBeVisible()
  const createdUrl = page.url()
  await page.goto(issuesUrl)
  const issueLink = page.getByRole('link', { exact: true, name: issueTitle })
  await expect(issueLink).toBeVisible()
  await checkpoint(page, testInfo, 'issue-created-canonical-list')
  const canonicalIssueUrl = new URL((await issueLink.getAttribute('href')) ?? '', page.url()).href
  expect(canonicalIssueUrl).toBe(createdUrl)
  await issueLink.click()
  await expect(page.getByRole('heading', { exact: true, name: issueTitle })).toBeVisible()
  await checkpoint(page, testInfo, 'issue-created-detail')
  await expect(page).toHaveURL(canonicalIssueUrl)
}

const verifyIssueContentUpdate = async (
  { issueBody, issueTitle, page, suffix }: { issueBody: string; issueTitle: string; page: Page; suffix: string },
  testInfo: TestInfo,
): Promise<string> => {
  const expectedUrl = new URL(page.url())
  expectedUrl.pathname = expectedUrl.pathname.replace(/[^/]+$/u, `updated-native-issue-${suffix.toLowerCase()}`)
  await page.getByText('Edit title and description', { exact: true }).click()
  const form = page.getByRole('form', { exact: true, name: 'Edit issue title and description' })
  await form.getByRole('textbox', { exact: true, name: 'Title' }).fill(issueTitle)
  await form.getByRole('textbox', { exact: true, name: 'Description (Markdown)' }).fill(issueBody)
  await submitNativeForm(form.getByRole('button', { exact: true, name: 'Save changes' }))
  await expect(page).toHaveURL(expectedUrl.href)
  const heading = page.getByRole('heading', { exact: true, name: issueTitle })
  const body = page.locator('#projektor-markdown-issue').getByText(issueBody, { exact: true })
  await expect(heading).toBeVisible()
  await expect(body).toBeVisible()
  await checkpoint(page, testInfo, 'issue-updated-canonical-body')
  await page.reload()
  await expect(page).toHaveURL(expectedUrl.href)
  await expect(heading).toBeVisible()
  await expect(body).toBeVisible()
  await checkpoint(page, testInfo, 'issue-updated-body-reload')
  return expectedUrl.href
}

const verifyAttachmentDownload = async ({
  page,
  attachment,
  testInfo,
  filename,
  file,
}: {
  page: Page
  attachment: Locator
  testInfo: TestInfo
  filename: string
  file: ReturnType<typeof textAttachment>
}): Promise<void> => {
  const downloadPromise = page.waitForEvent('download')
  await attachment.click()
  const download = await downloadPromise
  const downloadedFile = testInfo.outputPath(filename)
  await download.saveAs(downloadedFile)
  const downloadBytes = Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFile(downloadedFile))
  const bytes = await runTestEffect(Effect.provide(downloadBytes, NodeFileSystem.layer))
  expect(bytes).toEqual(Uint8Array.from(file.buffer))
  await checkpoint(page, testInfo, 'native-attachment-download')
}

const verifyAttachmentResponse = async (
  request: APIRequestContext,
  filePath: string,
  file: ReturnType<typeof textAttachment>,
): Promise<void> => {
  const apiFile = await request.get(`http://127.0.0.1:4392${filePath}`, {
    headers: { 'X-Workspace-Slug': 'projektor' },
  })
  expect(apiFile.status()).toBe(HTTP_OK)
  expect(await apiFile.body()).toEqual(file.buffer)
  expect(apiFile.headers()['content-type']).toBe('application/octet-stream')
  expect(apiFile.headers()['x-content-type-options']).toBe('nosniff')
}

const verifyAttachmentRemoval = async ({
  page,
  request,
  testInfo,
  filename,
  attachment,
  fileUrl,
}: {
  page: Page
  request: APIRequestContext
  testInfo: TestInfo
  filename: string
  attachment: Locator
  fileUrl: URL
}): Promise<void> => {
  const issueUrl = page.url()
  await submitNativeForm(page.getByRole('button', { exact: true, name: `Remove ${filename}` }))
  await expect(page).toHaveURL(issueUrl)
  await expect(attachment).toHaveCount(NO_MATCHES)
  await page.reload()
  await expect(attachment).toHaveCount(NO_MATCHES)
  const removedWebFile = await request.get(fileUrl.href)
  expect(removedWebFile.status()).toBe(HTTP_NOT_FOUND)
  const removedApiFile = await request.get(`http://127.0.0.1:4392${fileUrl.pathname}`, {
    headers: { 'X-Workspace-Slug': 'projektor' },
  })
  expect(removedApiFile.status()).toBe(HTTP_NOT_FOUND)
  await checkpoint(page, testInfo, 'native-attachment-deleted-reload')
}

const verifyNativeAttachment = async ({
  suffix,
  page,
  testInfo,
  request,
}: {
  suffix: string
  page: Page
  testInfo: TestInfo
  request: APIRequestContext
}): Promise<void> => {
  const issueUrl = page.url()
  const filename = `native-attachment-${suffix}.txt`
  const file = textAttachment(filename, 'native-html-attachment\0é\n', ATTACHMENT_FIXTURE_BYTES)
  await page.getByLabel('File', { exact: true }).setInputFiles(file)
  await checkpoint(page, testInfo, 'native-attachment-form')
  await submitNativeForm(page.getByRole('button', { exact: true, name: 'Upload file' }))
  await expect(page).toHaveURL(issueUrl)
  const section = page.getByRole('region', { exact: true, name: 'Issue attachments' })
  const attachment = section.getByRole('link', { exact: true, name: filename })
  await expect(attachment).toBeVisible()
  const fileUrl = new URL((await attachment.getAttribute('href')) ?? '', page.url())
  expect(fileUrl.pathname).toMatch(/^\/api\/files\/[^/]+$/u)
  expect(fileUrl.searchParams.get('workspace')).toBe('projektor')
  await verifyAttachmentResponse(request, fileUrl.pathname, file)
  await page.reload()
  await expect(attachment).toBeVisible()
  await checkpoint(page, testInfo, 'native-attachment-reload')
  await verifyAttachmentDownload({ page, attachment, testInfo, filename, file })
  await verifyAttachmentRemoval({ page, request, testInfo, filename, attachment, fileUrl })
}

const verifyIssueHistory = async ({
  page,
  issuesUrl,
  issueTitle,
  testInfo,
  issueUrl,
}: {
  page: Page
  issuesUrl: string
  issueTitle: string
  testInfo: TestInfo
  issueUrl: string
}): Promise<void> => {
  await page.goto(issuesUrl)
  await page.getByRole('link', { exact: true, name: issueTitle }).click()
  await expect(page).toHaveURL(issueUrl)
  await page.goBack()
  await expect(page).toHaveURL(issuesUrl)
  await expect(page.getByRole('link', { exact: true, name: issueTitle })).toBeVisible()
  await checkpoint(page, testInfo, 'issue-back-scoped-list')
  await page.goForward()
  await expect(page).toHaveURL(issueUrl)
  await expect(page.getByRole('heading', { exact: true, name: issueTitle })).toBeVisible()
  await checkpoint(page, testInfo, 'issue-forward-detail')
  await assertShell(page)
}

const openProjectWikiEditor = async (page: Page, projectUrl: string, testInfo: TestInfo): Promise<void> => {
  await page.goto(projectUrl)
  await checkpoint(page, testInfo, 'project')
  await page.getByRole('navigation', { name: 'Project' }).getByRole('link', { exact: true, name: 'Wiki' }).click()
  await expect(page).toHaveURL((url) => url.pathname === '/wiki')
  const wikiScope = new URL(page.url())
  expect(wikiScope.searchParams.get('workspace')).toBe('projektor')
  expect(wikiScope.searchParams.get('projectId')).toBe(new URL(projectUrl).searchParams.get('projectId'))
  await checkpoint(page, testInfo, 'project-scoped-wiki')
  const pages = page.getByRole('button', { exact: true, name: 'Pages' })
  if (await pages.isVisible()) {
    await pages.click()
  }
  await page.getByRole('link', { exact: true, name: 'Create page' }).click()
}

const verifyRenderedWiki = async ({
  page,
  wikiTitle,
  suffix,
  projectUrl,
  testInfo,
}: {
  page: Page
  wikiTitle: string
  suffix: string
  projectUrl: string
  testInfo: TestInfo
}): Promise<void> => {
  await page.getByRole('button', { exact: true, name: 'Create page' }).click()
  await expect(page.getByRole('heading', { exact: true, level: 1, name: wikiTitle })).toBeVisible()
  await expect(page.getByRole('heading', { exact: true, level: 2, name: `Comark acceptance ${suffix}` })).toBeVisible()
  await expect(page.locator('.markdown-content table')).toBeVisible()
  await expect(page.locator('.markdown-content pre.shiki')).toBeVisible()
  await expect(page.locator('strong').filter({ hasText: /^strong$/u })).toBeVisible()
  await expect(page.getByRole('link', { exact: true, name: 'Scoped project' })).toHaveAttribute('href', projectUrl)
  expect(await page.evaluate(() => '__acceptanceInjected' in globalThis)).toBe(false)
  await checkpoint(page, testInfo, 'wiki-created-comark-render')
  await expect(page).toHaveURL((url) => url.pathname.startsWith('/wiki/'))
}

const createAndReloadWiki = async ({
  page,
  projectUrl,
  testInfo,
  suffix,
}: {
  page: Page
  projectUrl: string
  testInfo: TestInfo
  suffix: string
}): Promise<{ wikiUrl: string; wikiTitle: string }> => {
  await openProjectWikiEditor(page, projectUrl, testInfo)
  const wikiTitle = `Native wiki ${suffix}`
  await page.getByRole('textbox', { name: 'Title (required)' }).fill(wikiTitle)
  await page.getByRole('textbox', { name: 'Slug (required)' }).fill(`native-wiki-${suffix.toLowerCase()}`)
  const editor = page.getByRole('textbox', { exact: true, name: 'Content (Markdown)' })
  await expect(editor).toBeVisible()
  await editor.fill(
    `## Comark acceptance ${suffix}\n\nA **strong** native paragraph.\n\n- One\n- Two\n\n| Surface | Status |\n| --- | --- |\n| Web | Ready |\n\n\`\`\`ts\nconst ready = true\n\`\`\`\n\n[Scoped project](${projectUrl})\n\n<script>window.__acceptanceInjected = true</script>`,
  )
  await checkpoint(page, testInfo, 'native-wiki-form')
  await verifyRenderedWiki({ page, wikiTitle, suffix, projectUrl, testInfo })
  const wikiUrl = page.url()
  expect(new URL(wikiUrl).searchParams.get('workspace')).toBe('projektor')
  expect(new URL(wikiUrl).searchParams.get('projectId')).toBe(new URL(projectUrl).searchParams.get('projectId'))
  await page.reload()
  await expect(page.getByRole('heading', { exact: true, level: 1, name: wikiTitle })).toBeVisible()
  await expect(page.getByRole('heading', { exact: true, level: 2, name: `Comark acceptance ${suffix}` })).toBeVisible()
  expect(await page.evaluate(() => '__acceptanceInjected' in globalThis)).toBe(false)
  await checkpoint(page, testInfo, 'wiki-reload-comark-render')
  return { wikiUrl, wikiTitle }
}

const verifySessionRefresh = async ({
  page,
  wikiUrl,
  wikiTitle,
  testInfo,
}: {
  page: Page
  wikiUrl: string
  wikiTitle: string
  testInfo: TestInfo
}): Promise<void> => {
  const timeOrigin = await page.evaluate(() => performance.timeOrigin)
  const refreshPost = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/auth/session' && response.request().method() === 'POST',
  )
  const refreshedDocument = page.waitForEvent('framenavigated', {
    predicate: (frame) => frame === page.mainFrame(),
  })
  const header = page.getByRole('banner')
  await header.getByText(/^Account:/u).click()
  await header.getByRole('button', { exact: true, name: 'Refresh session' }).click()
  const refreshedResponse = await refreshPost
  expect(refreshedResponse.status()).toBe(SEE_OTHER_STATUS)
  await refreshedDocument
  await expect(page).toHaveURL(wikiUrl)
  await expect(page.getByRole('heading', { exact: true, level: 1, name: wikiTitle })).toBeVisible()
  expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(timeOrigin)
  await checkpoint(page, testInfo, 'native-session-document-refresh')
}

const verifyPersistedColdIssue = async ({
  browser,
  baseURL,
  page,
  testInfo,
  issueUrl,
  issueTitle,
  issueBody,
}: {
  browser: Browser
  baseURL: string | undefined
  page: Page
  testInfo: TestInfo
  issueUrl: string
  issueTitle: string
  issueBody: string
}): Promise<void> => {
  /*
   * A fresh document with JS disabled proves the mutation reached real D1,
   * rather than being held in hydrated component state.
   */
  const noJs = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    viewport: page.viewportSize(),
  })
  try {
    const cold = await noJs.newPage()
    observeBrowser(cold, testInfo)
    const issueNavigationResponse = await cold.goto(issueUrl)
    expect(issueNavigationResponse?.status()).toBe(HTTP_OK)
    await expect(cold.getByRole('heading', { exact: true, name: issueTitle })).toBeVisible()
    await expect(cold.getByRole('paragraph').and(cold.getByText(issueBody, { exact: true }))).toBeVisible()
    await checkpoint(cold, testInfo, 'cold-persisted-issue-no-js')
  } finally {
    await noJs.close()
  }
}

export const verifyNativeCreation = async (
  {
    page,
    browser,
    baseURL,
    request,
  }: { page: Page; browser: Browser; baseURL: string | undefined; request: APIRequestContext },
  testInfo: TestInfo,
): Promise<void> => {
  const suffix = createFixtureSuffix().toUpperCase()
  const projectName = `Alchemy acceptance ${suffix}`
  const projectKey = `E${suffix}`
  const initialIssueTitle = `Native issue ${suffix}`
  const issueTitle = `Updated native issue ${suffix}`
  const issueBody = `Native Core-backed update ${suffix}`
  const projectUrl = await createProjectFromList({ page, testInfo, projectName, projectKey })
  const issuesUrl = await openNewIssueFromProject(page, testInfo)
  await createIssueFromForm(page, initialIssueTitle, testInfo)
  await page.reload()
  await expect(page.getByRole('heading', { exact: true, name: initialIssueTitle })).toBeVisible()
  await checkpoint(page, testInfo, 'issue')
  const issueUrl = await verifyIssueContentUpdate({ issueBody, issueTitle, page, suffix }, testInfo)
  await verifyNativeAttachment({ suffix, page, testInfo, request })
  await verifyIssueHistory({ page, issuesUrl, issueTitle, testInfo, issueUrl })
  const { wikiUrl, wikiTitle } = await createAndReloadWiki({ page, projectUrl, testInfo, suffix })
  await verifySessionRefresh({ page, wikiUrl, wikiTitle, testInfo })
  await verifyPersistedColdIssue({ browser, baseURL, page, testInfo, issueUrl, issueTitle, issueBody })
}
