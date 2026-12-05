import { NodeFileSystem } from '@effect/platform-node'
import { expect } from '@playwright/test'
import type { APIRequestContext, Page, TestInfo } from '@playwright/test'
import { Effect, FileSystem } from 'effect'

import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder, runTestEffect, waitMilliseconds } from '#tests/run-effect.ts'

import { checkpoint } from './browser-audit.ts'
import { hostPaths } from './host-paths.ts'
import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const NO_MATCHES = 0

const SINGLE_MATCH = 1

const CLOCK_TICK_WAIT_MS = 1100

const verifyMigrationReplay = async function verifyMigrationReplay(
  request: APIRequestContext,
  expectedMigrations: number,
): Promise<void> {
  const initialized = await request.post('http://127.0.0.1:4392/_fixture/reinitialize')
  expect(initialized.status(), await initialized.text()).toBe(HTTP_OK)
  expect(await initialized.json()).toEqual({ migrations: expectedMigrations })
}

const verifyMigrationReplayPreservesProject = async (
  request: APIRequestContext,
  project: { id: string; name: string },
  headers: Record<string, string>,
): Promise<void> => {
  // Both actual adapters reach the same private Core through native service bindings.
  // Reapplying the Core-owned fixture ledger must not replay historical DDL or lose data.
  const directory = hostPaths.resolve(import.meta.dirname, '../../migrations')
  const names = Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readDirectory(directory))
  const migrationNamesResult = await runTestEffect(Effect.provide(names, NodeFileSystem.layer))
  const migrationNames = migrationNamesResult.filter((migrationName) => /^\d{4}_.+\.sql$/u.test(migrationName))
  expect(migrationNames.length).toBeGreaterThan(NO_MATCHES)
  await verifyMigrationReplay(request, migrationNames.length)
  await verifyMigrationReplay(request, migrationNames.length)
  const response = await request.get(`http://127.0.0.1:4392/api/projects/${project.id}`, { headers })
  expect(response.status(), await response.text()).toBe(HTTP_OK)
  const persisted = await readAcceptanceJson(response, 'projectDetail')
  expect(persisted).toMatchObject(project)
  expect(persisted).not.toHaveProperty('description')
  expect(persisted).not.toHaveProperty('archivedAt')
}

export const verifyApiPersistence = async (
  { request, page }: { request: APIRequestContext; page: Page },
  testInfo: TestInfo,
): Promise<void> => {
  const suffix = createFixtureSuffix().toUpperCase()
  const name = `Shared D1 ${suffix}`
  const headers = { 'X-Workspace-Slug': 'projektor' }
  const write = await request.post('http://127.0.0.1:4392/api/projects', {
    data: { name, key: `D${suffix}` },
    headers,
  })
  expect(write.status(), await write.text()).toBe(HTTP_CREATED)
  const project = await readAcceptanceJson(write, 'project')
  expect(project.id).toBeTruthy()
  const response = await page.goto('/?workspace=projektor')
  expect(response?.status()).toBe(HTTP_OK)
  await verifyMigrationReplayPreservesProject(request, { id: project.id, name }, headers)
  const link = page.getByRole('link').filter({ has: page.getByText(name, { exact: true }) })
  await expect(link).toHaveCount(SINGLE_MATCH)
  expect(new URL((await link.getAttribute('href')) ?? '', page.url()).searchParams.get('projectId')).toBe(project.id)
  await checkpoint(page, testInfo, 'api-write-core-web-read')
  await link.click()
  await expect(page.getByRole('heading', { exact: true, level: 1, name })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { exact: true, level: 1, name })).toBeVisible()
  await checkpoint(page, testInfo, 'shared-db-project-reload')
}

const seedPrioritizedIssues = async (
  request: APIRequestContext,
  suffix: string,
): Promise<{ id: string; key: string; name: string }[]> => {
  const headers = { 'X-Workspace-Slug': 'projektor' }
  const session = await request.get('http://127.0.0.1:4392/auth/me')
  expect(session.status()).toBe(HTTP_OK)
  const { user } = await readAcceptanceJson(session, 'session')
  const projects: { id: string; key: string; name: string }[] = []
  await runInOrder(['A', 'B'], async (prefix): Promise<void> => {
    const created = await request.post('http://127.0.0.1:4392/api/projects', {
      data: { name: `Focus ${prefix} ${suffix}`, key: `${prefix}${suffix}` },
      headers,
    })
    expect(created.status(), await created.text()).toBe(HTTP_CREATED)
    projects.push(await readAcceptanceJson(created, 'project'))
  })
  const fixtures = [
    { priority: 'low', project: 1, status: 'in_review', title: 'Review first' },
    { priority: 'high', project: 1, status: 'in_progress', title: 'Progress high old' },
    { priority: 'low', project: 0, status: 'in_progress', title: 'Progress low' },
    { priority: 'urgent', project: 1, status: 'todo', title: 'Todo urgent' },
    { priority: 'high', project: 0, status: 'todo', title: 'Todo high' },
    { priority: 'urgent', project: 1, status: 'backlog', title: 'Backlog last' },
    { priority: 'urgent', project: 0, status: 'done', title: 'Completed hidden' },
    { priority: 'urgent', project: 1, status: 'cancelled', title: 'Cancelled hidden' },
  ]
  const create = async (fixture: (typeof fixtures)[number], assigned = true): Promise<void> => {
    const created = await request.post('http://127.0.0.1:4392/api/issues', {
      data: {
        projectId: projects[fixture.project].id,
        title: `${fixture.title} ${suffix}`,
        status: fixture.status,
        priority: fixture.priority,
        assigneeId: assigned ? user.id : undefined,
      },
      headers,
    })
    expect(created.status(), await created.text()).toBe(HTTP_CREATED)
  }
  await runInOrder(fixtures, async (fixture): Promise<void> => {
    await create(fixture)
  })
  await create({ priority: 'urgent', project: 0, status: 'todo', title: 'Unassigned hidden' }, false)
  // API timestamps have second precision. Ensure the new equal-priority work has a later persisted update.
  await waitMilliseconds(CLOCK_TICK_WAIT_MS)
  await create({ priority: 'high', project: 0, status: 'in_progress', title: 'Progress high new' })
  return projects
}

export const verifyMyIssues = async (
  { request, page }: { request: APIRequestContext; page: Page },
  testInfo: TestInfo,
): Promise<void> => {
  const suffix = createFixtureSuffix().toUpperCase()
  const projects = await seedPrioritizedIssues(request, suffix)
  await page.goto('/my-issues?workspace=projektor')
  await expect(page.getByRole('heading', { exact: true, name: 'My Issues' })).toBeVisible()
  await expect(page.locator('table')).toHaveCount(SINGLE_MATCH)
  await expect(page.getByRole('columnheader')).toHaveText(['Reference', 'Title', 'Priority', 'Status'])
  await runInOrder(projects, async (project): Promise<void> => {
    await expect(page.getByRole('heading', { name: project.name })).toHaveCount(NO_MATCHES)
  })
  await expect(page.getByText('Include done', { exact: true })).toHaveCount(NO_MATCHES)
  await runInOrder(['Completed hidden', 'Cancelled hidden', 'Unassigned hidden'], async (title): Promise<void> => {
    await expect(page.getByRole('link', { exact: true, name: `${title} ${suffix}` })).toHaveCount(NO_MATCHES)
  })
  const expected = [
    'Review first',
    'Progress high new',
    'Progress high old',
    'Progress low',
    'Todo urgent',
    'Todo high',
    'Backlog last',
  ].map((title) => `${title} ${suffix}`)
  const titles = page.getByRole('link', { name: new RegExp(` ${suffix}$`, 'u') })
  await expect(titles).toHaveText(expected)
  await runInOrder(await titles.all(), async (link): Promise<void> => {
    expect(new URL((await link.getAttribute('href')) ?? '', page.url()).searchParams.get('workspace')).toBe('projektor')
  })
  await checkpoint(page, testInfo, 'my-issues-open-focus-order')
  await page.reload()
  await expect(titles).toHaveText(expected)
}
