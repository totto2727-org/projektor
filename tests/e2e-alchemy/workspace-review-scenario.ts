import { expect, test } from '@playwright/test'
import type { Browser, APIRequestContext, Locator, Page, TestInfo } from '@playwright/test'
import { Predicate } from 'effect'

import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { observeBrowser, checkpoint } from './browser-audit.ts'
import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

interface ReviewProject {
  id: string
  key: string
  name: string
}
interface ReviewIssue {
  id: string
  number: number
  title: string
  targetLabel: string
  review?: string
  project: ReviewProject
}

const NO_MATCHES = 0

const EXTENDED_SCENARIO_TIMEOUT_MS = 120_000

const createReviewWorkspace = async (
  request: APIRequestContext,
): Promise<{
  projects: ReviewProject[]
  suffix: string
  user: Pick<Awaited<ReturnType<typeof readAcceptanceJson<'session'>>>['user'], 'id'>
  headers: { 'X-Workspace-Slug': string }
  workspaceSlug: string
}> => {
  const suffix = createFixtureSuffix().toUpperCase()
  const workspaceSlug = `review-${suffix.toLowerCase()}`
  const createdWorkspace = await request.post('http://127.0.0.1:4392/api/workspaces', {
    data: { name: `Cross review workspace ${suffix}`, slug: workspaceSlug },
  })
  expect(createdWorkspace.status(), await createdWorkspace.text()).toBe(HTTP_CREATED)
  const headers = { 'X-Workspace-Slug': workspaceSlug }
  const session = await request.get('http://127.0.0.1:4392/auth/me')
  expect(session.status()).toBe(HTTP_OK)
  const { user } = await readAcceptanceJson(session, 'session')
  const projects: ReviewProject[] = []
  await runInOrder(['A', 'B'], async (prefix): Promise<void> => {
    const created = await request.post('http://127.0.0.1:4392/api/projects', {
      data: { name: `Cross project ${prefix} ${suffix}`, key: `${prefix}${suffix}` },
      headers,
    })
    expect(created.status(), await created.text()).toBe(HTTP_CREATED)
    projects.push(await readAcceptanceJson(created, 'project'))
  })
  return { projects, suffix, user, headers, workspaceSlug }
}

const seedCrossProjectReviews = async ({
  projects,
  suffix,
  request,
  user,
  headers,
}: {
  projects: ReviewProject[]
  suffix: string
  request: APIRequestContext
  user: Pick<Awaited<ReturnType<typeof readAcceptanceJson<'session'>>>['user'], 'id'>
  headers: { 'X-Workspace-Slug': string }
}): Promise<ReviewIssue[]> => {
  const cases = [
    { assigned: true, project: 0, review: 'in_review', tag: 'Review assigned' },
    { assigned: false, project: 1, review: 'in_review', tag: 'Review unassigned' },
    { assigned: false, project: 0, review: 'fixing', tag: 'Fixing' },
    { assigned: true, project: 1, review: 'changes_requested', tag: 'Changes requested' },
    { assigned: false, project: 0, review: 'done', tag: 'Completed target' },
    { assigned: false, project: 1, tag: 'Ordinary newest' },
  ]
  const issues: ReviewIssue[] = []
  await runInOrder(cases, async (fixture): Promise<void> => {
    const project = projects[fixture.project]
    const title = `Cross review ${suffix} ${fixture.tag}`
    const created = await request.post('http://127.0.0.1:4392/api/issues', {
      data: { projectId: project.id, title, status: 'backlog', assigneeId: fixture.assigned ? user.id : undefined },
      headers,
    })
    expect(created.status(), await created.text()).toBe(HTTP_CREATED)
    const issue = await readAcceptanceJson(created, 'issue')
    const targetLabel = `${fixture.tag} target ${suffix}`
    if (Predicate.isNotNullish(fixture.review)) {
      const linked = await request.post('http://127.0.0.1:4392/api/files/links', {
        data: {
          kind: 'url',
          entityType: 'issue',
          entityId: issue.id,
          url: `https://example.com/cross-review/${issue.id}`,
          label: targetLabel,
        },
        headers,
      })
      expect(linked.status(), await linked.text()).toBe(HTTP_CREATED)
      const attachment = await readAcceptanceJson(linked, 'linkedAttachment')
      const selected = await request.patch(`http://127.0.0.1:4392/api/files/${attachment.id}/review-status`, {
        data: { issueId: issue.id, action: { kind: 'set', status: fixture.review } },
        headers,
      })
      expect(selected.status(), await selected.text()).toBe(HTTP_OK)
    }
    issues.push({ id: issue.id, number: issue.number, title, targetLabel, review: fixture.review, project })
  })
  return issues
}

const verifyProjectReviewSelection = async ({
  page,
  workspaceSlug,
  projects,
  assertReviewResults,
  issues,
  testInfo,
}: {
  page: Page
  workspaceSlug: string
  projects: ReviewProject[]
  assertReviewResults: (review: string) => Promise<void>
  issues: ReviewIssue[]
  testInfo: TestInfo
}): Promise<string> => {
  await page.goto(`/issues?workspace=${workspaceSlug}&projectId=${projects[0].id}`)
  await expect(page.getByText(`表示範囲: ${projects[0].key} · ${projects[0].name}`, { exact: true })).toBeVisible()
  await page.getByRole('link', { exact: true, name: '全プロジェクトのレビュー' }).click()
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('workspace') === workspaceSlug &&
      url.searchParams.get('review') === 'in_review' &&
      url.searchParams.get('view') === 'list' &&
      !url.searchParams.has('projectId') &&
      !url.searchParams.has('project'),
  )
  await expect(page.getByText('表示範囲: アクセスできる全プロジェクト', { exact: true })).toBeVisible()
  await assertReviewResults('in_review')
  const reviewUrl = page.url()
  await runInOrder(
    issues.filter((entry) => entry.review === 'in_review'),
    async (issue): Promise<void> => {
      await expect(
        page.getByText(`${issue.project.key}-${issue.number}`, { exact: true }).filter({ visible: true }),
      ).toBeVisible()
      const summary = page
        .getByRole('link', { exact: true, name: `Review targets: ${issue.targetLabel} (レビュー中)` })
        .filter({ visible: true })
      await summary.click()
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get('workspace') === workspaceSlug &&
          url.searchParams.get('tab') === 'review-targets' &&
          url.hash === '#review-targets' &&
          url.pathname.startsWith(`/projects/${issue.project.key}/issues/${issue.number}/`),
      )
      await expect(page.getByRole('heading', { exact: true, name: issue.title })).toBeVisible()
      await expect(page.getByText(issue.project.name, { exact: true }).filter({ visible: true })).toBeVisible()
      await page.goto(reviewUrl)
    },
  )
  await checkpoint(page, testInfo, 'cross-project-review-assigned-and-unassigned')
  return reviewUrl
}

const verifyReviewPagination = async ({
  reviewUrl,
  page,
  visibleTitles,
  testInfo,
}: {
  reviewUrl: string
  page: Page
  visibleTitles: () => Locator
  testInfo: TestInfo
}): Promise<void> => {
  const [firstTitle, secondTitle] = await visibleTitles().allTextContents()
  const paged = new URL(reviewUrl)
  paged.searchParams.set('limit', '1')
  await page.goto(paged.href)
  await expect(visibleTitles()).toHaveText([firstTitle])
  const pagination = page.getByRole('navigation', { exact: true, name: 'Issue pagination' })
  await pagination.getByRole('button', { exact: true, name: 'Next page' }).click()
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.has('cursor') &&
      url.searchParams.get('workspace') === paged.searchParams.get('workspace') &&
      url.searchParams.get('review') === 'in_review' &&
      url.searchParams.get('limit') === '1',
  )
  await expect(visibleTitles()).toHaveText([secondTitle])
  await expect(pagination.getByRole('link', { exact: true, name: 'First page' })).toHaveAttribute(
    'href',
    `${paged.pathname}${paged.search}`,
  )
  await checkpoint(page, testInfo, 'cross-project-review-native-next-page')
}

const verifyStatusTabs = async ({
  page,
  assertReviewResults,
  suffix,
  testInfo,
}: {
  page: Page
  assertReviewResults: (review: string) => Promise<void>
  suffix: string
  testInfo: TestInfo
}): Promise<void> => {
  const tabs = page.getByRole('navigation', { exact: true, name: 'レビューステータスで課題を絞り込む' })
  await tabs.getByRole('link', { exact: true, name: '修正中' }).click()
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('review') === 'fixing' &&
      url.searchParams.get('limit') === '1' &&
      !url.searchParams.has('cursor'),
  )
  await assertReviewResults('fixing')
  const fullPage = new URL(page.url())
  fullPage.searchParams.set('limit', '30')
  await page.goto(fullPage.href)
  await runInOrder(
    [
      ['in_review', 'レビュー中'],
      ['fixing', '修正中'],
      ['changes_requested', '要修正'],
      ['active', '未完了の対象'],
    ],
    async ([review, label]): Promise<void> => {
      await tabs.getByRole('link', { exact: true, name: label }).click()
      await expect(page).toHaveURL(
        (url) => url.searchParams.get('review') === review && !url.searchParams.has('cursor'),
      )
      await expect(tabs.getByRole('link', { exact: true, name: label })).toHaveAttribute('aria-current', 'page')
      await assertReviewResults(review)
      await page.getByRole('searchbox', { exact: true, name: 'Search issues' }).fill(suffix)
      await expect(page).toHaveURL(
        (url) => url.searchParams.get('q') === suffix && url.searchParams.get('review') === review,
      )
      await assertReviewResults(review)
      await page.reload()
      await assertReviewResults(review)
      await checkpoint(page, testInfo, `cross-project-review-search-${review}`)
    },
  )
}

const verifyColdWorkspaceReview = async ({
  browser,
  baseURL,
  page,
  testInfo,
  issues,
  suffix,
}: {
  browser: Browser
  baseURL: string | undefined
  page: Page
  testInfo: TestInfo
  issues: ReviewIssue[]
  suffix: string
}): Promise<void> => {
  const coldContext = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: page.viewportSize() })
  try {
    const cold = await coldContext.newPage()
    observeBrowser(cold, testInfo)
    const unsearched = new URL(page.url())
    unsearched.searchParams.delete('q')
    const coldPageResponse = await cold.goto(unsearched.href)
    expect(coldPageResponse?.status()).toBe(HTTP_OK)
    const search = cold.getByRole('searchbox', { exact: true, name: 'Search issues' })
    await search.fill(suffix)
    await search.press('Enter')
    await expect(cold).toHaveURL(
      (url) =>
        url.searchParams.get('workspace') === unsearched.searchParams.get('workspace') &&
        url.searchParams.get('review') === 'active' &&
        url.searchParams.get('q') === suffix,
    )
    await runInOrder(issues, async (issue): Promise<void> => {
      const link = cold.getByRole('link', { exact: true, name: issue.title }).filter({ visible: true })
      const assertion =
        Predicate.isNotNullish(issue.review) && issue.review !== 'done'
          ? expect(link).toBeVisible()
          : expect(link).toHaveCount(NO_MATCHES)
      await assertion
    })
    await cold
      .getByRole('navigation', { exact: true, name: 'レビューステータスで課題を絞り込む' })
      .getByRole('link', { exact: true, name: '要修正' })
      .click()
    await expect(cold).toHaveURL(
      (url) => url.searchParams.get('review') === 'changes_requested' && url.searchParams.get('q') === suffix,
    )
    await expect(search).toHaveValue(suffix)
    await expect(
      cold
        .getByRole('link', { exact: true, name: `Cross review ${suffix} Changes requested` })
        .filter({ visible: true }),
    ).toBeVisible()
    await checkpoint(cold, testInfo, 'cross-project-review-cold-no-js-native-tab')
  } finally {
    await coldContext.close()
  }
}

export const verifyWorkspaceReviews = async (
  {
    request,
    page,
    browser,
    baseURL,
  }: { request: APIRequestContext; page: Page; browser: Browser; baseURL: string | undefined },
  testInfo: TestInfo,
): Promise<void> => {
  test.setTimeout(EXTENDED_SCENARIO_TIMEOUT_MS)
  const { projects, suffix, user, headers, workspaceSlug } = await createReviewWorkspace(request)
  const issues = await seedCrossProjectReviews({ projects, suffix, request, user, headers })
  const visibleTitles = (): Locator =>
    page.getByRole('link', { name: new RegExp(`^Cross review ${suffix} `, 'u') }).filter({ visible: true })
  const assertReviewResults = async (review: string): Promise<void> => {
    const expected = issues.filter((issue) =>
      review === 'active' ? Predicate.isNotNullish(issue.review) && issue.review !== 'done' : issue.review === review,
    )
    await expect(visibleTitles()).toHaveCount(expected.length)
    await runInOrder(issues, async (issue): Promise<void> => {
      const link = page.getByRole('link', { exact: true, name: issue.title }).filter({ visible: true })
      const assertion = expected.includes(issue) ? expect(link).toBeVisible() : expect(link).toHaveCount(NO_MATCHES)
      await assertion
    })
  }
  const reviewUrl = await verifyProjectReviewSelection({
    page,
    workspaceSlug,
    projects,
    assertReviewResults,
    issues,
    testInfo,
  })

  await verifyReviewPagination({ reviewUrl, page, visibleTitles, testInfo })

  await verifyStatusTabs({ page, assertReviewResults, suffix, testInfo })
  await verifyColdWorkspaceReview({ browser, baseURL, page, testInfo, issues, suffix })
}
