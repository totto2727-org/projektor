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
    browser: Browser
    baseURL: string | undefined
    request: APIRequestContext
    testInfo: TestInfo
    scope: string
    emptyIssueUrl: string
  }

interface ReviewControls {
  targets: Locator
  candidates: Locator
  openPicker: () => Promise<void>
  selection: (name: string) => Locator
  selectTarget: (name: string) => Locator
  removeTarget: (name: string) => Locator
  status: (name: string) => Locator
  state: (name: string, label: string) => Locator
  saveStatus: (name: string) => Locator
}

const reviewControls = (page: Page): ReviewControls => {
  const targets = page.getByRole('region', { exact: true, name: 'レビュー対象' })
  const candidates = targets.getByRole('list', { exact: true, name: '選択できる添付ファイルとURL' })
  const picker = targets.getByText(/^レビュー対象を選択 \(\d+\)$/u)
  const openPicker = async (): Promise<void> => {
    if (!(await candidates.isVisible())) {
      await picker.click()
    }
    await expect(candidates).toBeVisible()
  }
  const selection = (name: string): Locator =>
    targets.getByRole('form', { exact: true, name: `Review target selection: ${name}` })
  const selectTarget = (name: string): Locator =>
    selection(name).getByRole('button', { exact: true, name: 'Select for review' })
  const removeTarget = (name: string): Locator =>
    selection(name).getByRole('button', { exact: true, name: 'Remove from review' })
  const status = (name: string): Locator =>
    targets.getByRole('combobox', { exact: true, name: `${name}のレビューステータス` })
  const state = (name: string, label: string): Locator =>
    targets
      .getByRole('list', { exact: true, name: '選択済みのレビュー対象' })
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { exact: true, name }) })
      .getByText(label, { exact: true })
      .filter({ visible: true })
  const saveStatus = (name: string): Locator =>
    targets
      .getByRole('form', { exact: true, name: `Review status: ${name}` })
      .getByRole('button', { exact: true, name: 'Save status' })
  return { targets, candidates, openPicker, selection, selectTarget, removeTarget, status, state, saveStatus }
}

const expectFocusedReview = async (page: Page): Promise<void> => {
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('tab') === 'review-targets' && url.searchParams.get('workspace') === 'projektor',
  )
  await expect(page.getByRole('link', { exact: true, name: '課題全体に戻る' })).toBeVisible()
  await expect(page.getByRole('region', { exact: true, name: 'Issue attachments' })).toHaveCount(NO_MATCHES)
  await expect(page.getByRole('heading', { exact: true, name: 'Description' })).toHaveCount(NO_MATCHES)
  await expect(page.getByRole('heading', { exact: true, name: 'Update issue' })).toHaveCount(NO_MATCHES)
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
}: ReviewFixture): Promise<ReviewControls & { issueUrl: string }> => {
  await page.goto(`/issues/view?id=${issue.id}&${scope}`)
  await expect(page.getByRole('heading', { exact: true, name: title })).toBeVisible()
  const issueUrl = page.url()
  const controls = reviewControls(page)
  const { targets, candidates, selectTarget, status } = controls
  await expect(candidates).toBeVisible()
  await expect(targets.getByRole('link', { exact: true, name: 'レビュー対象に集中' })).toBeVisible()
  await runInOrder([filename, urlLabel, ordinaryLabel], async (name): Promise<void> => {
    await expect(selectTarget(name)).toBeEnabled()
    await expect(status(name)).toHaveCount(NO_MATCHES)
  })
  await expect(targets.getByText('表示するレビュー対象はありません。', { exact: true })).toBeVisible()
  await checkpoint(page, testInfo, 'review-targets-default-optional')
  return { ...controls, issueUrl }
}

type ReviewScreen = ReviewFixture & Awaited<ReturnType<typeof openReviewControls>>

const issueAttachments = (page: Page): Locator => page.getByRole('region', { exact: true, name: 'Issue attachments' })

const withColdPage = async (
  { page, browser, baseURL, testInfo }: ReviewFixture,
  verify: (cold: Page) => Promise<void>,
): Promise<void> => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: page.viewportSize() })
  try {
    const cold = await context.newPage()
    observeBrowser(cold, testInfo)
    await verify(cold)
  } finally {
    await context.close()
  }
}

const verifyBrowserAttachmentMetadata = async (
  { request, emptyIssue, headers }: Pick<ReviewFixture, 'request' | 'emptyIssue' | 'headers'>,
  browserUrl: string,
): Promise<void> => {
  const browserAttachments = await request.get(
    `http://127.0.0.1:4392/api/files?entityType=issue&entityId=${emptyIssue.id}`,
    { headers },
  )
  expect(browserAttachments.status(), await browserAttachments.text()).toBe(HTTP_OK)
  // oxlint-disable-next-line unicorn/no-null -- The HTTP attachment payload includes a nullable reviewStatus before selection.
  expect(await browserAttachments.json()).toMatchObject([{ url: browserUrl, reviewStatus: null }])
}

const assertInvalidUrl = async (input: Locator, submit: Locator): Promise<void> => {
  await input.fill('https://[broken')
  await submit.press('Enter')
  await expect(input).toBeFocused()
  await expect(input.and(input.page().locator(':invalid'))).toBeVisible()
}

const verifyBrowserAttachment = async ({
  page,
  emptyIssueUrl,
  suffix,
  testInfo,
  ...fixture
}: ReviewFixture): Promise<void> => {
  const response = await page.goto(emptyIssueUrl)
  expect(response?.status()).toBe(HTTP_OK)
  const attachments = issueAttachments(page)
  const urlInput = attachments.getByRole('textbox', { exact: true, name: 'URL' })
  const submitUrl = attachments.getByRole('button', { exact: true, name: 'Add URL' })
  await expect(urlInput).toBeVisible()
  await assertInvalidUrl(urlInput, submitUrl)
  await expect(attachments.getByText('No attachments.', { exact: true })).toBeVisible()
  const browserUrl = `http://example.com/${suffix}/browser`
  const browserLabel = `Browser reference ${suffix}`
  await urlInput.fill(browserUrl)
  await attachments.getByRole('textbox', { exact: true, name: 'Label (optional)' }).fill(browserLabel)
  await submitUrl.press('Enter')
  const attachmentLink = attachments.getByRole('link', { exact: true, name: browserLabel })
  await expect(attachmentLink).toHaveAttribute('href', browserUrl)
  await page.reload()
  await expect(attachmentLink).toBeVisible()
  await verifyBrowserAttachmentMetadata(fixture, browserUrl)
  await checkpoint(page, testInfo, 'review-targets-browser-url-standard-validation')
}

const verifyReviewSelectionControls = async ({
  selectTarget,
  removeTarget,
  openPicker,
  filename,
  status,
  state,
  saveStatus,
  page,
  scope,
  issueUrl,
  testInfo,
}: ReviewScreen): Promise<void> => {
  await selectTarget(filename).click()
  await expectFocusedReview(page)
  await expect(status(filename)).toHaveValue('fixing')
  await expect(status(filename)).toBeEnabled()
  await expect(status(filename).locator('option')).toHaveText(['修正中', 'レビュー中', '要修正', '完了'])
  const values = await status(filename)
    .locator('option')
    .evaluateAll((options) => options.map((option) => option.getAttribute('value')))
  expect(values).toStrictEqual(['fixing', 'in_review', 'changes_requested', 'done'])
  await page.reload()
  await expect(removeTarget(filename)).toBeEnabled()
  await expect(status(filename)).toHaveValue('fixing')
  await page.goto(`/issues?${scope}&view=list`)
  await expect(
    page.getByRole('link', { exact: true, name: `Review targets: ${filename} (修正中)` }).filter({ visible: true }),
  ).toContainText('レビュー不要')
  await page.goto(issueUrl)
  await runInOrder(
    [
      { value: 'in_review', label: 'レビュー中', previous: '修正中' },
      { value: 'changes_requested', label: '要修正', previous: 'レビュー中' },
    ] as const,
    async ({ value, label, previous }): Promise<void> => {
      await status(filename).selectOption(value)
      await expect(status(filename)).toHaveValue(value)
      await expect(status(filename)).toBeEnabled()
      await expect(state(filename, previous)).toBeVisible()
      await saveStatus(filename).click()
      await expect(state(filename, label)).toBeVisible()
      await page.reload()
      await expect(status(filename)).toHaveValue(value)
      await checkpoint(page, testInfo, `review-targets-persisted-${value}`)
    },
  )
  await removeTarget(filename).click()
  await expect(status(filename)).toHaveCount(NO_MATCHES)
  await page.reload()
  await openPicker()
  await expect(selectTarget(filename)).toBeEnabled()
}

const selectReviewAttachments = async ({
  page,
  issueUrl,
  filename,
  ordinaryLabel,
  selectTarget,
  openPicker,
  saveStatus,
  state,
  status,
  urlLabel,
}: ReviewScreen): Promise<void> => {
  const attachments = issueAttachments(page)
  await page.goto(issueUrl)
  await expect(attachments.getByRole('link', { exact: true, name: filename })).toBeVisible()
  await expect(attachments.getByRole('link', { exact: true, name: ordinaryLabel })).toBeVisible()

  await selectTarget(filename).click()
  await expect(status(filename)).toBeEnabled()
  await openPicker()
  await selectTarget(urlLabel).click()
  await expect(status(urlLabel)).toBeEnabled()
  await status(urlLabel).selectOption('in_review')
  await expect(status(urlLabel)).toBeEnabled()
  await saveStatus(urlLabel).click()
  await expect(state(urlLabel, 'レビュー中')).toBeVisible()
  await page.reload()
  await expect(status(filename)).toHaveValue('fixing')
  await expect(status(urlLabel)).toHaveValue('in_review')
  await openPicker()
  await expect(selectTarget(ordinaryLabel)).toBeEnabled()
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
  candidates,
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
    await expectFocusedReview(page)
    await expect(candidates).toBeHidden()
    await expect(targets.getByRole('heading', { exact: true, name: 'レビュー対象 (2)' })).toBeVisible()
    await expect(status(urlLabel)).toHaveValue('in_review')
  })
}

const verifyFocusedReviewCount = async ({
  status,
  saveStatus,
  filename,
  page,
  targets,
  testInfo,
}: ReviewScreen): Promise<void> => {
  await status(filename).selectOption('in_review')
  await expect(status(filename)).toBeEnabled()
  await saveStatus(filename).click()
  await expect(targets.getByText('レビュー待ち: 2件', { exact: true })).toBeVisible()
  await page.reload()
  await expect(targets.getByText('レビュー待ち: 2件', { exact: true })).toBeVisible()
  await checkpoint(page, testInfo, 'review-targets-focused-multiple-in-review')
}

const verifyColdReviewSelection = async (cold: Page, ordinaryLabel: string): Promise<void> => {
  const { openPicker, removeTarget, selectTarget, status, state, saveStatus } = reviewControls(cold)
  await openPicker()
  await selectTarget(ordinaryLabel).press('Enter')
  await expect(status(ordinaryLabel)).toHaveValue('fixing')
  await status(ordinaryLabel).selectOption('changes_requested')
  await saveStatus(ordinaryLabel).press('Enter')
  await expect(state(ordinaryLabel, '要修正')).toBeVisible()
  await cold.reload()
  await expect(status(ordinaryLabel)).toHaveValue('changes_requested')
  await removeTarget(ordinaryLabel).press('Enter')
  await expect(status(ordinaryLabel)).toHaveCount(NO_MATCHES)
  await openPicker()
  await expect(selectTarget(ordinaryLabel)).toBeEnabled()
}

const verifyColdReviewNote = async (cold: Page, targets: Locator, suffix: string): Promise<void> => {
  const note = `Please check both attachments before release ${suffix}.`
  await targets.getByRole('textbox', { exact: true, name: 'Review note' }).fill(note)
  await targets.getByRole('button', { exact: true, name: 'Add review note' }).press('Enter')
  await expectFocusedReview(cold)
  await cold.getByRole('link', { exact: true, name: '課題全体に戻る' }).click()
  await expect(cold.getByRole('heading', { exact: true, name: 'Description' })).toBeVisible()
  const persistedNote = cold
    .locator('#issue-comments')
    .getByRole('paragraph')
    .and(cold.getByText(note, { exact: true }))
  await expect(persistedNote).toHaveCount(SINGLE_MATCH)
  await cold.reload()
  await expect(persistedNote).toHaveCount(SINGLE_MATCH)
}

const verifyColdIssueReview = async (screen: ReviewScreen): Promise<void> => {
  const { page, testInfo, filename, urlLabel, ordinaryLabel, suffix } = screen
  const focusedUrl = page.url()
  await withColdPage(screen, async (cold) => {
    const focusedPageResponse = await cold.goto(focusedUrl)
    expect(focusedPageResponse?.status()).toBe(HTTP_OK)
    await expectFocusedReview(cold)
    const { targets: coldTargets } = reviewControls(cold)
    await expect(coldTargets.getByRole('heading', { exact: true, name: 'レビュー対象 (2)' })).toBeVisible()
    await expect(coldTargets.getByText('レビュー待ち: 2件', { exact: true })).toBeVisible()
    await expect(coldTargets.getByRole('link', { exact: true, name: filename })).toBeVisible()
    await expect(coldTargets.getByRole('link', { exact: true, name: urlLabel })).toBeVisible()
    await checkpoint(cold, testInfo, 'review-targets-cold-focused-no-js')
    await verifyColdReviewSelection(cold, ordinaryLabel)
    await verifyColdReviewNote(cold, coldTargets, suffix)
    await checkpoint(cold, testInfo, 'review-targets-cold-note-persisted')
  })
}

const verifyCompletedAttachments = async ({
  filename,
  urlLabel,
  status,
  saveStatus,
  page,
  scope,
  title,
  issueUrl,
  selection,
  selectTarget,
  targets,
  ordinaryLabel,
  testInfo,
}: ReviewScreen): Promise<void> => {
  await runInOrder([filename, urlLabel], async (name): Promise<void> => {
    await status(name).selectOption('done')
    await saveStatus(name).click()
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
  await expect(selection(filename)).toHaveCount(NO_MATCHES)
  await expect(selection(urlLabel)).toHaveCount(NO_MATCHES)
  await expect(targets.getByText('表示するレビュー対象はありません。', { exact: true })).toBeVisible()
  await expect(selectTarget(ordinaryLabel)).toBeEnabled()
  await runInOrder([filename, urlLabel, ordinaryLabel], async (name): Promise<void> => {
    await expect(issueAttachments(page).getByRole('link', { exact: true, name })).toBeVisible()
  })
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
  selection,
  selectTarget,
  testInfo,
}: ReviewScreen): Promise<void> => {
  // Completed targets are intentionally hidden in Web, so reopen them through the supported API.
  await runInOrder(
    [
      { key: 'done', label: 'Done' },
      { key: 'cancelled', label: 'Cancelled' },
    ],
    async (terminal): Promise<void> => {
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
      const issueStatus = page.getByRole('combobox', { exact: true, name: 'Status' })
      const selectedStatusId = await issueStatus.selectOption({ label: terminal.label })
      await page.getByRole('button', { exact: true, name: 'Update status' }).click()
      await expect(issueStatus).toHaveValue(selectedStatusId[0])
      await expect(targets.getByText('表示するレビュー対象はありません。', { exact: true })).toBeVisible()
      await page.reload()
      await expect(issueStatus).toHaveValue(selectedStatusId[0])
      await expect(targets.getByText('表示するレビュー対象はありません。', { exact: true })).toBeVisible()
      await runInOrder(attachmentFixtures, async (attachment): Promise<void> => {
        const metadata = await request.get(`http://127.0.0.1:4392/api/files/${attachment.id}/metadata`, { headers })
        expect(metadata.status(), await metadata.text()).toBe(HTTP_OK)
        expect(await metadata.json()).toMatchObject({
          id: attachment.id,
          filename: attachment.filename,
          // oxlint-disable-next-line unicorn/no-null -- Cancellation and ordinary attachments retain an explicit cleared reviewStatus on the API.
          reviewStatus: terminal.key === 'done' && attachment.filename !== ordinaryLabel ? 'done' : null,
        })
        await expect(issueAttachments(page).getByRole('link', { exact: true, name: attachment.filename })).toBeVisible()
        await expect(status(attachment.filename)).toHaveCount(NO_MATCHES)
        const assertion =
          terminal.key === 'cancelled' || attachment.filename === ordinaryLabel
            ? expect(selectTarget(attachment.filename)).toBeEnabled()
            : expect(selection(attachment.filename)).toHaveCount(NO_MATCHES)
        await assertion
      })
      await checkpoint(page, testInfo, `review-targets-owner-${terminal.key}-attachments-preserved`)
    },
  )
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
  const fixture = { ...issues, ...files, page, browser, baseURL, request, testInfo, scope, emptyIssueUrl }
  const controls = await openReviewControls(fixture)
  const screen = { ...fixture, ...controls }
  await verifyReviewSelectionControls(screen)
  await selectReviewAttachments(screen)
  await verifyIssueReviewSummaries(screen)
  await verifyFocusedReviewCount(screen)
  await verifyColdIssueReview(screen)
  await verifyCompletedAttachments(screen)
  await verifyTerminalIssueTransitions(screen)
  await withColdPage(fixture, async (cold) => verifyBrowserAttachment({ ...fixture, page: cold }))
}
