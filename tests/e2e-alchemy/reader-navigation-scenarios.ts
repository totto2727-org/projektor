import { expect, test } from '@playwright/test'
import type { Browser, APIRequestContext, Page, TestInfo } from '@playwright/test'

import { HTTP_FORBIDDEN, HTTP_CREATED, HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { runInOrder } from '#tests/run-effect.ts'

import { observeBrowser, checkpoint } from './browser-audit.ts'
import { createFixtureSuffix, createReaderFixtures } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const SINGLE_MATCH = 1

const EXTENDED_SCENARIO_TIMEOUT_MS = 120_000

const READER_SCENARIO_COUNT = 21

interface ReaderRoute {
  id: string
  path: string
  heading?: string
  text?: string
  body?: string
}

const wikiAndFeedbackRoutes = (
  {
    wiki,
    sourceName,
    sourceId,
    feedbackBody,
  }: Pick<Awaited<ReturnType<typeof createReaderFixtures>>, 'wiki' | 'sourceName' | 'sourceId' | 'feedbackBody'>,
  scope: string,
): ReaderRoute[] => [
  {
    id: 'wiki-index',
    path: `/wiki?${scope}`,
    text: 'Select a page from the wiki navigation.',
  },
  {
    body: 'Persisted Wiki reader body.',
    heading: wiki.title,
    id: 'wiki-query',
    path: `/wiki/view?slug=${wiki.slug}&${scope}`,
  },
  {
    body: 'Persisted Wiki reader body.',
    heading: wiki.title,
    id: 'wiki-path',
    path: `/wiki/${wiki.slug}?${scope}`,
  },
  {
    body: sourceName,
    heading: 'Feedback sources',
    id: 'feedback-grid',
    path: `/feedback?${scope}`,
  },
  {
    body: feedbackBody,
    heading: sourceName,
    id: 'feedback-query',
    path: `/feedback/view?sourceId=${sourceId}&${scope}`,
  },
  {
    body: feedbackBody,
    heading: sourceName,
    id: 'feedback-path',
    path: `/feedback/${sourceId}?${scope}`,
  },
]

const readerRoutes = ({
  project,
  issue,
  wiki,
  sourceId,
  sourceName,
  shareToken,
  epic,
  group,
  sprints,
  feedbackBody,
}: Awaited<ReturnType<typeof createReaderFixtures>>): ReaderRoute[] => {
  const scope = new URLSearchParams({ workspace: 'projektor', projectId: project.id }).toString()
  return [
    { body: project.name, heading: 'Projects', id: 'projects', path: '/?workspace=projektor' },
    {
      body: issue.title,
      heading: project.name,
      id: 'overview-query',
      path: `/projects/view?${scope}`,
    },
    {
      body: issue.title,
      heading: project.name,
      id: 'overview-path',
      path: `/projects/view/${project.slug}?workspace=projektor`,
    },
    { heading: 'Getting started', id: 'help', path: '/help' },
    { body: issue.title, heading: 'Issues', id: 'issues', path: `/issues?${scope}` },
    {
      body: 'Persisted reader body.',
      heading: issue.title,
      id: 'issue-query',
      path: `/issues/view?id=${issue.id}&${scope}`,
    },
    {
      body: 'Persisted reader body.',
      heading: issue.title,
      id: 'issue-path',
      path: `/projects/${project.key}/issues/${issue.number}/reader-issue?workspace=projektor`,
    },
    {
      body: issue.title,
      heading: 'My Issues',
      id: 'my-issues',
      path: '/my-issues?workspace=projektor',
    },
    { body: epic.title, heading: 'Epics', id: 'epics', path: `/epics?${scope}` },
    { body: sprints[0].name, heading: 'Sprints', id: 'sprints', path: `/sprints?${scope}` },
    { heading: 'Metrics', id: 'metrics', path: `/metrics?${scope}` },
    ...wikiAndFeedbackRoutes({ wiki, sourceName, sourceId, feedbackBody }, scope),
    {
      body: group.name,
      id: 'groups',
      path: '/settings/groups?workspace=projektor',
      text: 'You manage which groups can access which projects.',
    },
    { heading: 'Connect Claude Code', id: 'tokens', path: '/settings/tokens?workspace=projektor' },
    {
      body: 'Persisted reader body.',
      heading: issue.title,
      id: 'share-query',
      path: `/share/view?token=${shareToken}`,
    },
    {
      body: 'Persisted reader body.',
      heading: issue.title,
      id: 'share-path',
      path: `/share/${shareToken}`,
    },
  ]
}

const readRouteCases = async (request: APIRequestContext): Promise<ReaderRoute[]> => {
  const records = await createReaderFixtures(request)
  const cases = readerRoutes(records)
  expect(cases).toHaveLength(READER_SCENARIO_COUNT)
  return cases
}

export const verifyReaderRoutes = async (
  {
    request,
    browser,
    baseURL,
    page,
  }: { request: APIRequestContext; browser: Browser; baseURL: string | undefined; page: Page },
  testInfo: TestInfo,
): Promise<void> => {
  test.setTimeout(EXTENDED_SCENARIO_TIMEOUT_MS)
  const cases = await readRouteCases(request)
  await runInOrder([false, true], async (javaScriptEnabled): Promise<void> => {
    const context = await browser.newContext({
      baseURL,
      javaScriptEnabled,
      viewport: page.viewportSize(),
    })
    try {
      const reader = await context.newPage()
      observeBrowser(reader, testInfo)
      await runInOrder(cases, async (route): Promise<void> => {
        const response = await reader.goto(route.path)
        expect(response?.status(), route.id).toBe(HTTP_OK)
        if (isNonEmptyText(route.heading)) {
          await expect(reader.getByRole('heading', { exact: true, level: 1, name: route.heading })).toBeVisible()
        }
        if (isNonEmptyText(route.text)) {
          await expect(reader.getByText(route.text, { exact: true })).toBeVisible()
        }
        if (isNonEmptyText(route.body)) {
          await expect(reader.locator('body')).toContainText(route.body)
        }
        await checkpoint(reader, testInfo, `${javaScriptEnabled ? 'js-on' : 'js-off'}-${route.id}`)
      })
    } finally {
      await context.close()
    }
  })
}

const verifyGroupTabs = async ({
  page,
  user,
  testInfo,
  group,
}: {
  page: Page
  user: Readonly<{ email: string }>
  testInfo: TestInfo
  group: Readonly<{ name: string }>
}): Promise<void> => {
  await page.goto('/settings/groups?workspace=projektor')
  await page.getByRole('link', { exact: true, name: 'Members' }).click()
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('view') === 'members' && url.searchParams.get('workspace') === 'projektor',
  )
  await expect(page.getByRole('link', { exact: true, name: 'Members' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('main')).toContainText(user.email)
  await checkpoint(page, testInfo, 'groups-members-tab')
  await page.reload()
  await expect(page.getByRole('link', { exact: true, name: 'Members' })).toHaveAttribute('aria-current', 'page')
  await page.getByRole('link', { exact: true, name: 'Groups' }).click()
  await expect(page).toHaveURL(
    (url) => !url.searchParams.has('view') && url.searchParams.get('workspace') === 'projektor',
  )
  await expect(page.getByRole('link', { exact: true, name: 'Groups' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('main')).toContainText(group.name)
  await checkpoint(page, testInfo, 'groups-groups-tab')
}

const verifyFeedbackTabs = async ({
  page,
  sourceId,
  scope,
  feedbackBody,
  testInfo,
}: {
  page: Page
  sourceId: string
  scope: string
  feedbackBody: string
  testInfo: TestInfo
}): Promise<void> => {
  await page.goto(`/feedback/${sourceId}?${scope}`)
  await runInOrder(
    [
      ['Summary', 'summary'],
      ['Settings', 'settings'],
      ['Items', 'items'],
    ],
    async ([name, value]): Promise<void> => {
      await page.getByRole('tab', { exact: true, name }).click()
      await expect(page).toHaveURL(
        (url) => url.searchParams.get('tab') === value && url.searchParams.get('workspace') === 'projektor',
      )
      await expect(page.getByRole('tab', { exact: true, name })).toHaveAttribute('aria-selected', 'true')
      const expectedTabContent = (): string => {
        if (value === 'items') {
          return feedbackBody
        }
        return value === 'summary' ? 'acceptance-v1' : 'Created'
      }
      await expect(page.getByRole('tabpanel')).toContainText(expectedTabContent())
      await checkpoint(page, testInfo, `feedback-tab-${value}`)
    },
  )
  await page.goBack()
  await expect(page.getByRole('tab', { exact: true, name: 'Settings' })).toHaveAttribute('aria-selected', 'true')
  await checkpoint(page, testInfo, 'feedback-history-settings')
  await page.goForward()
  await expect(page.getByRole('tab', { exact: true, name: 'Items' })).toHaveAttribute('aria-selected', 'true')
  await page.reload()
  await expect(page.getByRole('tab', { exact: true, name: 'Items' })).toHaveAttribute('aria-selected', 'true')
  await checkpoint(page, testInfo, 'feedback-reloaded-items')
}

export const verifyDatasetNavigation = async (
  { request, page }: { request: APIRequestContext; page: Page },
  testInfo: TestInfo,
): Promise<void> => {
  const { project, sourceId, sprints, group, user, feedbackBody } = await createReaderFixtures(request)
  const scope = new URLSearchParams({ workspace: 'projektor', projectId: project.id }).toString()
  await page.goto(`/sprints?${scope}`)
  await runInOrder(
    [
      ['planned', 'planned'],
      ['active', 'active'],
      ['completed', 'completed'],
      ['all', 'all'],
    ],
    async ([name, value]): Promise<void> => {
      await page.getByRole('link', { exact: true, name }).click()
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get('status') === value &&
          url.searchParams.get('projectId') === project.id &&
          url.searchParams.get('workspace') === 'projektor',
      )
      await expect(page.getByRole('link', { exact: true, name })).toHaveAttribute('aria-current', 'page')
      await runInOrder(
        sprints.filter((sprint) => value === 'all' || sprint.status === value),
        async (sprint): Promise<void> => {
          await expect(page.locator('body')).toContainText(sprint.name)
        },
      )
      await checkpoint(page, testInfo, `sprint-tab-${value}`)
    },
  )
  await verifyGroupTabs({ page, user, testInfo, group })
  await verifyFeedbackTabs({ page, sourceId, scope, feedbackBody, testInfo })
}

const selectAmbiguousProject = async ({
  page,
  key,
  testInfo,
  projects,
}: {
  page: Page
  key: string
  testInfo: TestInfo
  projects: { id: string; name: string }[]
}): Promise<void> => {
  await page.goto(`/issues?project=${key}`)
  await expect(page.getByRole('heading', { exact: true, name: 'Select a project' })).toBeVisible()
  await checkpoint(page, testInfo, 'ambiguous-project-key-no-default-tenant')
  await page.getByLabel('Project', { exact: true }).selectOption(projects[1].id)
  await page.getByRole('button', { exact: true, name: 'Continue' }).click()
  await expect(page).toHaveURL((url) => url.searchParams.get('projectId') === projects[1].id)
  await expect(page.getByRole('heading', { exact: true, name: 'Issues' })).toBeVisible()
  await checkpoint(page, testInfo, 'native-collision-project-selection')
}

const verifyCreatedProjectNavigation = async ({
  page,
  projectName,
  slug,
  testInfo,
}: {
  page: Page
  projectName: string
  slug: string
  testInfo: TestInfo
}): Promise<void> => {
  const link = page.getByRole('link').filter({ has: page.getByText(projectName, { exact: true }) })
  await expect(link).toHaveCount(SINGLE_MATCH)
  expect(new URL((await link.getAttribute('href')) ?? '', page.url()).searchParams.get('workspace')).toBe(slug)
  await link.click()
  await expect(page.getByRole('heading', { exact: true, level: 1, name: projectName })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { exact: true, level: 1, name: projectName })).toBeVisible()
  await checkpoint(page, testInfo, 'second-workspace-native-create-reload')
  await page
    .getByRole('navigation', { name: 'Project sections' })
    .getByRole('link', { exact: true, name: 'Issues' })
    .click()
  await expect(page).toHaveURL((url) => url.pathname === '/issues' && url.searchParams.get('workspace') === slug)
  await checkpoint(page, testInfo, 'second-workspace-native-issues-link')
  await page.goBack()
  await expect(page.getByRole('heading', { exact: true, level: 1, name: projectName })).toBeVisible()
  await checkpoint(page, testInfo, 'second-workspace-history-overview')
}

const createScopedProject = async ({
  page,
  suffix,
  slug,
  testInfo,
}: {
  page: Page
  suffix: string
  slug: string
  testInfo: TestInfo
}): Promise<void> => {
  await page.goto('/')
  await page.getByText('+ New project', { exact: true }).click()
  await expect(page.getByRole('combobox', { exact: true, name: 'Workspace' })).toHaveValue('')
  const projectName = `Second native ${suffix}`
  await page.getByRole('textbox', { exact: true, name: 'Name' }).fill(projectName)
  await page.getByRole('textbox', { exact: true, name: 'Key' }).fill(`N${suffix.toUpperCase()}`)
  await expect(page.getByRole('button', { exact: true, name: 'Create project' })).toBeDisabled()
  await page.getByRole('combobox', { exact: true, name: 'Workspace' }).selectOption(slug)
  await checkpoint(page, testInfo, 'explicit-second-workspace-native-form')
  await page.getByRole('button', { exact: true, name: 'Create project' }).click()
  await verifyCreatedProjectNavigation({ page, projectName, slug, testInfo })
}

export const verifyWorkspaceSelection = async (
  { request, page }: { request: APIRequestContext; page: Page },
  testInfo: TestInfo,
): Promise<void> => {
  const suffix = createFixtureSuffix()
  const slug = `second-${suffix}`
  const createdWorkspace = await request.post('http://127.0.0.1:4392/api/workspaces', {
    data: { name: `Second workspace ${suffix}`, slug },
  })
  expect(createdWorkspace.status(), await createdWorkspace.text()).toBe(HTTP_CREATED)
  const key = `C${suffix.toUpperCase()}`
  const projects: { id: string; name: string }[] = []
  await runInOrder(['projektor', slug], async (workspace): Promise<void> => {
    const created = await request.post('http://127.0.0.1:4392/api/projects', {
      data: { name: `Collision ${workspace}`, key },
      headers: { 'X-Workspace-Slug': workspace },
    })
    expect(created.status(), await created.text()).toBe(HTTP_CREATED)
    projects.push(await readAcceptanceJson(created, 'project'))
  })
  await selectAmbiguousProject({ page, key, testInfo, projects })
  await createScopedProject({ page, suffix, slug, testInfo })
  const mismatch = await request.get(`/issues?workspace=projektor&projectId=${projects[1].id}`)
  expect([HTTP_FORBIDDEN, HTTP_NOT_FOUND]).toContain(mismatch.status())
  expect(await mismatch.text()).not.toContain(projects[1].name)
}
