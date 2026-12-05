import { expect, test } from '@playwright/test'
import type { Browser, APIRequestContext, Locator, Page, TestInfo } from '@playwright/test'

import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { observeBrowser, checkpoint } from './browser-audit.ts'
import { createFixtureSuffix, textAttachment } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const NO_MATCHES = 0

const SINGLE_MATCH = 1

const EXTENDED_SCENARIO_TIMEOUT_MS = 120_000

const createReviewIssues = async (
  request: APIRequestContext,
): Promise<{
  suffix: string
  headers: { 'X-Workspace-Slug': string }
  issue: Awaited<ReturnType<typeof readAcceptanceJson<'issue'>>>
  project: Awaited<ReturnType<typeof readAcceptanceJson<'project'>>>
  emptyIssue: Awaited<ReturnType<typeof readAcceptanceJson<'issue'>>>
  title: string
}> => {
  const suffix = createFixtureSuffix().toUpperCase()
  const headers = { 'X-Workspace-Slug': 'projektor' }
  const session = await request.get('http://127.0.0.1:4392/auth/me')
  expect(session.status()).toBe(HTTP_OK)
  const { user } = await readAcceptanceJson(session, 'session')
  const createdProject = await request.post('http://127.0.0.1:4392/api/projects', {
    data: { name: `Review acceptance ${suffix}`, key: `V${suffix}` },
    headers,
  })
  expect(createdProject.status(), await createdProject.text()).toBe(HTTP_CREATED)
  const project = await readAcceptanceJson(createdProject, 'project')
  const createIssue = async (title: string): ReturnType<typeof readAcceptanceJson<'issue'>> => {
    const response = await request.post('http://127.0.0.1:4392/api/issues', {
      data: { projectId: project.id, title, status: 'backlog', assigneeId: user.id },
      headers,
    })
    expect(response.status(), await response.text()).toBe(HTTP_CREATED)
    return readAcceptanceJson(response, 'issue')
  }
  const title = `Review target primary ${suffix}`
  const issue = await createIssue(title)
  const emptyIssue = await createIssue(`Review target empty ${suffix}`)
  return { suffix, headers, issue, project, emptyIssue, title }
}

const seedReviewAttachments = async ({
  suffix,
  request,
  headers,
  issue,
}: {
  suffix: string
  request: APIRequestContext
  headers: { 'X-Workspace-Slug': string }
  issue: Awaited<ReturnType<typeof readAcceptanceJson<'issue'>>>
}): Promise<{
  filename: string
  urlLabel: string
  ordinaryLabel: string
  attachmentFixtures: { id: string; filename: string }[]
}> => {
  const filename = `review-file-${suffix}.txt`
  const urlLabel = `Review design ${suffix}`
  const ordinaryLabel = `Ordinary reference ${suffix}`
  const uploaded = await request.post('http://127.0.0.1:4392/api/files', {
    headers,
    multipart: {
      file: textAttachment(filename, 'Real review attachment\n'),
      entityType: 'issue',
      entityId: issue.id,
    },
  })
  expect(uploaded.status(), await uploaded.text()).toBe(HTTP_CREATED)
  const uploadedAttachment = await readAcceptanceJson(uploaded, 'attachment')
  const attachmentFixtures: { id: string; filename: string }[] = [{ id: uploadedAttachment.id, filename }]
  await runInOrder([urlLabel, ordinaryLabel], async (label): Promise<void> => {
    const linked = await request.post('http://127.0.0.1:4392/api/files/links', {
      data: {
        entityType: 'issue',
        entityId: issue.id,
        kind: 'url',
        url: `https://example.com/${suffix}/${encodeURIComponent(label)}`,
        label,
      },
      headers,
    })
    expect(linked.status(), await linked.text()).toBe(HTTP_CREATED)
    const linkedAttachment = await readAcceptanceJson(linked, 'linkedAttachment')
    attachmentFixtures.push({ id: linkedAttachment.id, filename: label })
  })
  return { filename, urlLabel, ordinaryLabel, attachmentFixtures }
}

type ReviewFixture = Awaited<ReturnType<typeof createReviewIssues>> &
  Awaited<ReturnType<typeof seedReviewAttachments>> & {
    page: Page
    request: APIRequestContext
    testInfo: TestInfo
    scope: string
    emptyIssueUrl: string
  }

const openReviewControls = async ({
  page,
  issue,
  scope,
  title,
  filename,
  urlLabel,
  ordinaryLabel,
  testInfo,
}: ReviewFixture): Promise<{
  selected: (name: string) => Locator
  status: (name: string) => Locator
  issueUrl: string
  targets: Locator
}> => {
  await page.goto(`/issues/view?id=${issue.id}&${scope}`)
  await expect(page.getByRole('heading', { exact: true, name: title })).toBeVisible()
  const issueUrl = page.url()
  const targets = page.getByRole('region', { exact: true, name: 'レビュー対象' })
  const selected = (name: string): Locator =>
    targets.getByRole('checkbox', { exact: true, name: `${name}をレビュー対象にする` })
  const status = (name: string): Locator =>
    targets.getByRole('combobox', { exact: true, name: `${name}のレビューステータス` })
  await runInOrder([filename, urlLabel, ordinaryLabel], async (name): Promise<void> => {
    await expect(selected(name)).not.toBeChecked()
    await expect(status(name)).toHaveCount(NO_MATCHES)
  })
  await expect(targets.getByText('表示するレビュー対象はありません。', { exact: true })).toBeVisible()
  await checkpoint(page, testInfo, 'review-targets-default-optional')
  return { selected, status, issueUrl, targets }
}

type ReviewScreen = ReviewFixture & Awaited<ReturnType<typeof openReviewControls>>

const verifyBrowserAttachment = async ({
  page,
  emptyIssueUrl,
  suffix,
  request,
  emptyIssue,
  headers,
  testInfo,
}: ReviewFixture): Promise<void> => {
  await page.goto(emptyIssueUrl)
  await page.getByRole('button', { name: /Add URL/u }).click()
  const urlInput = page.getByPlaceholder('https://example.com/…', { exact: true })
  await urlInput.fill('https://[broken')
  await page.getByRole('button', { exact: true, name: 'Add' }).click()
  await expect(page.getByRole('alert')).toHaveText('Enter a valid URL.')
  const browserUrl = `http://example.com/${suffix}/browser`
  const browserLabel = `Browser reference ${suffix}`
  await urlInput.fill(browserUrl)
  await page.getByPlaceholder('Label (optional)', { exact: true }).fill(browserLabel)
  await page.getByRole('button', { exact: true, name: 'Add' }).click()
  await expect(page.getByRole('link', { exact: true, name: browserLabel })).toHaveAttribute('href', browserUrl)
  await page.reload()
  await expect(page.getByRole('link', { exact: true, name: browserLabel })).toBeVisible()
  const browserAttachments = await request.get(
    `http://127.0.0.1:4392/api/files?entityType=issue&entityId=${emptyIssue.id}`,
    { headers },
  )
  expect(browserAttachments.status(), await browserAttachments.text()).toBe(HTTP_OK)
  // oxlint-disable-next-line unicorn/no-null -- The HTTP attachment payload includes a nullable reviewStatus before selection.
  expect(await browserAttachments.json()).toMatchObject([{ url: browserUrl, reviewStatus: null }])
  await checkpoint(page, testInfo, 'review-targets-browser-url-standard-validation')
}

const verifyReviewSelectionControls = async ({
  selected,
  filename,
  status,
  page,
  scope,
  issueUrl,
  targets,
  testInfo,
}: ReviewScreen): Promise<void> => {
  // These writes use the real browser ServerFn and private Core, not fixture SQL or API mutations.
  await selected(filename).click()
  await expect(status(filename)).toHaveValue('fixing')
  await expect(status(filename)).toBeEnabled()
  await expect(status(filename).locator('option')).toHaveText(['修正中', 'レビュー中', '要修正', '完了'])
  await page.reload()
  await expect(selected(filename)).toBeChecked()
  await expect(status(filename)).toHaveValue('fixing')
  await page.goto(`/issues?${scope}&view=list`)
  await expect(
    page.getByRole('link', { exact: true, name: `Review targets: ${filename} (修正中)` }).filter({ visible: true }),
  ).toContainText('レビュー不要')
  await page.goto(issueUrl)
  await runInOrder(
    [
      ['in_review', 'レビュー中'],
      ['changes_requested', '要修正'],
    ],
    async ([value, label]): Promise<void> => {
      await status(filename).selectOption(value)
      await expect(status(filename)).toHaveValue(value)
      await expect(status(filename)).toBeEnabled()
      await expect(
        targets
          .getByRole('listitem')
          .filter({ has: page.getByRole('checkbox', { exact: true, name: `${filename}をレビュー対象にする` }) })
          .locator('span')
          .filter({ hasText: new RegExp(`^${label}$`, 'u') }),
      ).toBeVisible()
      await page.reload()
      await expect(status(filename)).toHaveValue(value)
      await checkpoint(page, testInfo, `review-targets-persisted-${value}`)
    },
  )
  await selected(filename).click()
  await expect(status(filename)).toHaveCount(NO_MATCHES)
  await page.reload()
  await expect(selected(filename)).not.toBeChecked()
}

const selectReviewAttachments = async ({
  page,
  filename,
  ordinaryLabel,
  selected,
  status,
  urlLabel,
}: ReviewScreen): Promise<Locator> => {
  const attachments = page.locator('section').filter({ has: page.getByText('Attachments (3)', { exact: true }) })
  await expect(attachments.getByRole('link', { exact: true, name: filename })).toBeVisible()
  await expect(attachments.getByRole('link', { exact: true, name: ordinaryLabel })).toBeVisible()

  await selected(filename).click()
  await expect(status(filename)).toBeEnabled()
  await selected(urlLabel).click()
  await expect(status(urlLabel)).toBeEnabled()
  await status(urlLabel).selectOption('in_review')
  await expect(status(urlLabel)).toBeEnabled()
  await page.reload()
  await expect(status(filename)).toHaveValue('fixing')
  await expect(status(urlLabel)).toHaveValue('in_review')
  await expect(selected(ordinaryLabel)).not.toBeChecked()
  return attachments
}

const verifyIssueReviewSummaries = async ({
  urlLabel,
  scope,
  suffix,
  issue,
  emptyIssue,
  request,
  headers,
  page,
  testInfo,
  targets,
  status,
}: ReviewScreen): Promise<void> => {
  const prioritySummary = `Review targets: ${urlLabel} +1 (レビュー中)`
  const routes = [
    { name: 'list', path: `/issues?${scope}&view=list` },
    { name: 'backlog', path: `/issues?${scope}&view=backlog` },
    { name: 'board', path: `/issues?${scope}&view=board` },
    { name: 'my-issues', path: '/my-issues?workspace=projektor' },
    { name: 'search', path: `/issues?${scope}&q=${suffix}` },
  ]
  await runInOrder(routes, async (route): Promise<void> => {
    /*
     * Board intentionally excludes backlog. Move only the fixture's issue workflow,
     * leaving review selection and review statuses exclusively browser-mutated.
     */
    if (route.name === 'board' || route.name === 'my-issues') {
      await runInOrder([issue, emptyIssue], async (fixture): Promise<void> => {
        const moved = await request.patch(`http://127.0.0.1:4392/api/issues/${fixture.id}`, {
          data: { status: route.name === 'board' ? 'todo' : 'backlog' },
          headers,
        })
        expect(moved.status(), await moved.text()).toBe(HTTP_OK)
      })
    }
    await page.goto(route.path)
    const summary = page.getByRole('link', { exact: true, name: prioritySummary }).filter({ visible: true })
    await expect(summary).toHaveCount(SINGLE_MATCH)
    await expect(summary).toContainText('+1')
    await expect(summary).not.toContainText('レビュー不要')
    await expect(
      page.getByRole('link', { exact: true, name: 'Review targets: 対象なし' }).filter({ visible: true }).first(),
    ).toBeVisible()
    await checkpoint(page, testInfo, `review-targets-summary-${route.name}`)
    // Both the priority target and +N share a native focused-view link.
    await summary.getByText('+1', { exact: true }).click()
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('tab') === 'review-targets' && url.searchParams.get('workspace') === 'projektor',
    )
    await expect(targets.getByRole('heading', { exact: true, name: 'レビュー対象 (2)' })).toBeVisible()
    await expect(status(urlLabel)).toHaveValue('in_review')
  })
}

const verifyFocusedReviewCount = async ({ status, filename, page, targets, testInfo }: ReviewScreen): Promise<void> => {
  await status(filename).selectOption('in_review')
  await expect(status(filename)).toBeEnabled()
  await page.reload()
  await expect(targets.getByText('レビュー待ち: 2件', { exact: true })).toBeVisible()
  await checkpoint(page, testInfo, 'review-targets-focused-multiple-in-review')
}

const verifyColdIssueReview = async ({
  page,
  browser,
  baseURL,
  testInfo,
  filename,
  urlLabel,
  emptyIssueUrl,
}: ReviewScreen & { browser: Browser; baseURL: string | undefined }): Promise<void> => {
  const focusedUrl = page.url()
  const coldContext = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: page.viewportSize() })
  try {
    const cold = await coldContext.newPage()
    observeBrowser(cold, testInfo)
    const focusedPageResponse = await cold.goto(focusedUrl)
    expect(focusedPageResponse?.status()).toBe(HTTP_OK)
    const coldTargets = cold.getByRole('region', { exact: true, name: 'レビュー対象' })
    await expect(coldTargets.getByRole('heading', { exact: true, name: 'レビュー対象 (2)' })).toBeVisible()
    await expect(coldTargets.getByText('レビュー待ち: 2件', { exact: true })).toBeVisible()
    await expect(coldTargets.getByRole('link', { exact: true, name: filename })).toBeVisible()
    await expect(coldTargets.getByRole('link', { exact: true, name: urlLabel })).toBeVisible()
    await expect(
      coldTargets.getByText('対象とステータスの変更にはJavaScriptが必要です。リンクから対象を開けます。', {
        exact: true,
      }),
    ).toBeVisible()
    await checkpoint(cold, testInfo, 'review-targets-cold-focused-no-js')
    const emptyIssueResponse = await cold.goto(emptyIssueUrl)
    expect(emptyIssueResponse?.status()).toBe(HTTP_OK)
    await expect(cold.getByRole('button', { name: /Add URL/u })).toBeDisabled()
  } finally {
    await coldContext.close()
  }
}

const verifyCompletedAttachments = async ({
  filename,
  urlLabel,
  status,
  page,
  scope,
  title,
  issueUrl,
  selected,
  targets,
  ordinaryLabel,
  attachments,
  testInfo,
}: ReviewScreen & { attachments: Locator }): Promise<void> => {
  await runInOrder([filename, urlLabel], async (name): Promise<void> => {
    await status(name).selectOption('done')
    await expect(status(name)).toHaveCount(NO_MATCHES)
  })
  await page.goto(`/issues?${scope}&view=list`)
  const completedSummary = page
    .getByRole('link', { exact: true, name: title })
    .filter({ visible: true })
    .locator('..')
    .getByRole('link', { exact: true, name: 'Review targets: 対象なし' })
  await expect(completedSummary).toBeVisible()
  await expect(completedSummary).not.toContainText('+1')
  await page.goto(issueUrl)
  await expect(status(filename)).toHaveCount(NO_MATCHES)
  await expect(status(urlLabel)).toHaveCount(NO_MATCHES)
  await expect(selected(filename)).toHaveCount(NO_MATCHES)
  await expect(selected(urlLabel)).toHaveCount(NO_MATCHES)
  await expect(targets.getByText('表示するレビュー対象はありません。', { exact: true })).toBeVisible()
  await expect(selected(ordinaryLabel)).not.toBeChecked()
  await expect(attachments.getByRole('link', { exact: true, name: ordinaryLabel })).toBeVisible()
  await checkpoint(page, testInfo, 'review-targets-complete-normal-attachments-preserved')
}

const verifyTerminalIssueTransitions = async ({
  request,
  issue,
  headers,
  attachmentFixtures,
  ordinaryLabel,
  page,
  status,
  filename,
  urlLabel,
  targets,
  attachments,
  selected,
  testInfo,
}: ReviewScreen & { attachments: Locator }): Promise<void> => {
  /*
   * Completed targets are intentionally hidden in Web. The supported external
   * review API reopens them before each owning-issue terminal transition.
   */
  await runInOrder(['done', 'cancelled'], async (terminal): Promise<void> => {
    const reopened = await request.patch(`http://127.0.0.1:4392/api/issues/${issue.id}`, {
      data: { status: 'backlog' },
      headers,
    })
    expect(reopened.status(), await reopened.text()).toBe(HTTP_OK)
    await runInOrder(
      attachmentFixtures.filter((entry) => entry.filename !== ordinaryLabel),
      async (attachment): Promise<void> => {
        const review = await request.patch(`http://127.0.0.1:4392/api/files/${attachment.id}/review-status`, {
          data: { issueId: issue.id, status: 'in_review' },
          headers,
        })
        expect(review.status(), await review.text()).toBe(HTTP_OK)
      },
    )
    await page.reload()
    await expect(status(filename)).toHaveValue('in_review')
    await expect(status(urlLabel)).toHaveValue('in_review')
    const closed = await request.patch(`http://127.0.0.1:4392/api/issues/${issue.id}`, {
      data: { status: terminal },
      headers,
    })
    expect(closed.status(), await closed.text()).toBe(HTTP_OK)
    await page.reload()
    await expect(targets.getByText('表示するレビュー対象はありません。', { exact: true })).toBeVisible()
    await runInOrder(attachmentFixtures, async (attachment): Promise<void> => {
      const metadata = await request.get(`http://127.0.0.1:4392/api/files/${attachment.id}/metadata`, { headers })
      expect(metadata.status(), await metadata.text()).toBe(HTTP_OK)
      expect(await metadata.json()).toMatchObject({
        id: attachment.id,
        filename: attachment.filename,
        // oxlint-disable-next-line unicorn/no-null -- Cancellation and ordinary attachments retain an explicit cleared reviewStatus on the API.
        reviewStatus: terminal === 'done' && attachment.filename !== ordinaryLabel ? 'done' : null,
      })
      await expect(attachments.getByRole('link', { exact: true, name: attachment.filename })).toBeVisible()
      await expect(status(attachment.filename)).toHaveCount(NO_MATCHES)
      const assertion =
        terminal === 'cancelled' || attachment.filename === ordinaryLabel
          ? expect(selected(attachment.filename)).not.toBeChecked()
          : expect(selected(attachment.filename)).toHaveCount(NO_MATCHES)
      await assertion
    })
    await checkpoint(page, testInfo, `review-targets-owner-${terminal}-attachments-preserved`)
  })
}

export const verifyIssueReviews = async (
  {
    request,
    page,
    browser,
    baseURL,
  }: { request: APIRequestContext; page: Page; browser: Browser; baseURL: string | undefined },
  testInfo: TestInfo,
): Promise<void> => {
  test.setTimeout(EXTENDED_SCENARIO_TIMEOUT_MS)
  const issues = await createReviewIssues(request)
  const files = await seedReviewAttachments({ request, ...issues })
  const scope = new URLSearchParams({ workspace: 'projektor', projectId: issues.project.id }).toString()
  const emptyIssueUrl = `/issues/view?id=${issues.emptyIssue.id}&${scope}`
  const fixture = { ...issues, ...files, page, request, testInfo, scope, emptyIssueUrl }
  await verifyBrowserAttachment(fixture)
  const controls = await openReviewControls(fixture)
  const screen = { ...fixture, ...controls }
  await verifyReviewSelectionControls(screen)
  const attachments = await selectReviewAttachments(screen)
  await verifyIssueReviewSummaries(screen)
  await verifyFocusedReviewCount(screen)
  await verifyColdIssueReview({ ...screen, browser, baseURL })
  const review = { ...screen, attachments }
  await verifyCompletedAttachments(review)
  await verifyTerminalIssueTransitions(review)
}
