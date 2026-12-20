import { expect, test } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'

import { HTTP_CONFLICT, HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { HTTP_SEE_OTHER } from '@/effect-ui/issues/contract.ts'

import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const api = 'http://127.0.0.1:4392/api'
const workspace = 'projektor'
const workspaceScope = new URLSearchParams({ workspace, scope: 'workspace' })
const headers = { 'X-Workspace-Slug': workspace }

const filteredProject = async (
  request: APIRequestContext,
): Promise<{ scope: URLSearchParams; title: string; slug: string }> => {
  const suffix = createFixtureSuffix()
  const project = await request.post(`${api}/projects`, {
    headers,
    data: { name: `Wiki filters ${suffix}`, key: `W${suffix.toUpperCase()}` },
  })
  expect(project.status(), await project.text()).toBe(HTTP_CREATED)
  const { id: projectId } = await readAcceptanceJson(project, 'project')
  const title = `Wiki guide ${suffix}`
  const slug = `wiki-guide-${suffix}`
  const created = await request.post(`${api}/wiki`, {
    headers,
    data: {
      projectId,
      slug,
      title,
      content: '---\ntype: reference\nstatus: current\ntags: [ops]\n---\nQuick start',
    },
  })
  expect(created.status(), await created.text()).toBe(HTTP_CREATED)
  return { scope: new URLSearchParams({ workspace, projectId }), title, slug }
}

const navigation = async (page: Page): Promise<Locator> => {
  const trigger = page.getByRole('button', { name: 'Pages', exact: true })
  if (await trigger.isVisible()) {
    await trigger.press('Enter')
  }
  return page.getByRole('navigation', { name: 'Wiki pages' })
}

const submit = async (
  page: Page,
  form: Locator,
  { name, path }: { name: string; path: string },
): Promise<URLSearchParams> => {
  await expect(form).toHaveAttribute('method', 'post')
  await expect(form).toHaveAttribute('action', path)
  const posted = page.waitForResponse((response) => response.request().method() === 'POST')
  await form.getByRole('button', { name, exact: true }).press('Enter')
  const response = await posted
  expect(response.status()).toBe(HTTP_SEE_OTHER)
  return new URLSearchParams(response.request().postData() ?? '')
}

const editorForm = (page: Page): Locator => page.getByRole('main').locator('form')
const editorContent = (page: Page): Locator => page.getByLabel('Content (Markdown)', { exact: true })

const publishPrivateDraft = async (page: Page, path: string, edit: string): Promise<void> => {
  await page.getByRole('link', { name: 'Edit page' }).click()
  await expect(page).toHaveURL(edit)
  const form = editorForm(page)
  await expect(form.locator('input[type="hidden"][name="baseRevisionId"]')).toHaveValue('')
  const draftHead = form.locator('input[type="hidden"][name="expectedDraftRevision"]')
  await expect(draftHead).toHaveValue('')
  await editorContent(page).fill('Private draft text')
  const saved = await submit(page, form, { name: 'Save private draft', path: edit })
  expect(saved.get('intent')).toBe('save-draft')
  await expect(draftHead).toHaveValue(/\S/u)
  const revision = await draftHead.inputValue()

  await page.goto(path)
  await expect(page.getByText('Original published text', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Preview your saved draft' }).click()
  await expect(page.getByText('Private draft text', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Back to editing' }).click()
  const published = await submit(page, form, { name: 'Publish changes', path: edit })
  expect({ intent: published.get('intent'), draftHead: published.get('expectedDraftRevision') }).toStrictEqual({
    intent: 'publish',
    draftHead: revision,
  })
  await expect(page).toHaveURL(path)
  await expect(page.getByText('Private draft text', { exact: true })).toBeVisible()
}

const restoreInitialRevision = async (page: Page, path: string): Promise<void> => {
  const history = page
    .getByRole('main')
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'History' }) })
  await history.locator('ol').getByRole('link').click()
  const restore = page.getByRole('form', { name: 'Restore this revision' })
  const base = restore.locator('input[type="hidden"][name="baseRevisionId"]')
  await expect(base).toHaveValue(/\S/u)
  const revisionId = await base.inputValue()
  const action = (await restore.getAttribute('action')) ?? ''
  expect(action).toMatch(new RegExp(`/revisions/${RegExp.escape(revisionId)}/restore\\?`, 'u'))
  const posted = await submit(page, restore, { name: 'Restore this revision', path: action })
  expect(posted.get('baseRevisionId')).toBe(revisionId)
  await expect(page).toHaveURL(path)
  await expect(page.getByText('Original published text', { exact: true })).toBeVisible()
}

test.describe('Wiki native forms without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('submits search filters and preserves the selected project when following and clearing results', async ({
    page,
    request,
  }) => {
    const { scope, title, slug } = await filteredProject(request)
    const response = await page.goto(`/wiki?${scope}`)
    expect(response?.status()).toBe(HTTP_OK)
    const pages = await navigation(page)
    await pages.getByRole('searchbox', { name: 'Search wiki pages' }).fill('Quick')
    await pages.getByLabel('Page type').selectOption('reference')
    await pages.getByLabel('Page status').selectOption('current')
    await pages.getByLabel('Tags', { exact: true }).fill('missing, ops')
    await pages.getByRole('button', { name: 'Search / apply filters' }).press('Enter')
    await expect(page).toHaveURL(`/wiki?${scope}&q=Quick&type=reference&status=current&tags=missing%2C+ops`)
    const results = await navigation(page)
    await results.getByRole('link', { name: title, exact: true }).click()
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
    const opened = await navigation(page)
    await expect(opened.getByRole('link', { name: title, exact: true })).toHaveAttribute('aria-current', 'page')
    await opened.getByRole('link', { name: 'Clear search and filters' }).click()
    await expect(page).toHaveURL(`/wiki/${slug}?${scope}`)
  })

  test('creates, saves and publishes a private draft, then restores the previous publication', async ({ page }) => {
    const slug = `wiki-editor-${createFixtureSuffix()}`
    const path = `/wiki/${slug}?${workspaceScope}`
    const edit = `/wiki/${slug}/edit?${workspaceScope}`
    const create = `/wiki/new?${workspaceScope}`
    const response = await page.goto(create)
    expect(response?.status()).toBe(HTTP_OK)
    await page.getByLabel('Title (required)', { exact: true }).fill('Wiki form publication')
    await page.getByLabel('Slug (required)', { exact: true }).fill(slug)
    await editorContent(page).fill('Original published text')
    await submit(page, editorForm(page), { name: 'Create page', path: create })
    await expect(page).toHaveURL(path)
    await publishPrivateDraft(page, path, edit)
    await restoreInitialRevision(page, path)
  })
})

const saveDraftBeforeFirstRevision = async (
  page: Page,
  request: APIRequestContext,
): Promise<{ slug: string; edit: string; path: string }> => {
  const slug = `wiki-draft-conflict-${createFixtureSuffix()}`
  const edit = `/wiki/${slug}/edit?${workspaceScope}`
  const path = `/wiki/${slug}?${workspaceScope}`
  const created = await request.post(`${api}/wiki`, {
    headers,
    data: { slug, title: 'Wiki draft conflict', content: 'Original publication' },
  })
  expect(created.status(), await created.text()).toBe(HTTP_CREATED)
  await page.goto(edit)
  const form = editorForm(page)
  await expect(form.locator('input[name="baseRevisionId"]')).toHaveValue('')
  await editorContent(page).fill('Private draft text')
  await submit(page, form, { name: 'Save private draft', path: edit })
  return { slug, edit, path }
}

test.describe('Wiki draft conflict without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('keeps a reopened draft and does not overwrite intervening published content', async ({ page, request }) => {
    const { slug, edit, path } = await saveDraftBeforeFirstRevision(page, request)
    const intervening = await request.put(`${api}/wiki/${slug}`, {
      headers,
      data: { content: 'Intervening publication', baseRevision: { kind: 'no-revision' } },
    })
    expect(intervening.status(), await intervening.text()).toBe(HTTP_OK)

    await page.goto(edit)
    const form = editorForm(page)
    await expect(form.locator('input[name="baseRevisionId"]')).toHaveValue('')
    await expect(editorContent(page)).toHaveValue('Private draft text')
    const posted = page.waitForResponse((response) => response.request().method() === 'POST')
    await form.getByRole('button', { name: 'Publish changes', exact: true }).press('Enter')
    const response = await posted
    expect(response.status()).toBe(HTTP_CONFLICT)
    await expect(page.getByLabel('Content', { exact: true })).toHaveValue('Private draft text')

    await page.goto(path)
    await expect(page.getByText('Intervening publication', { exact: true })).toBeVisible()
    await page.goto(edit)
    await expect(editorContent(page)).toHaveValue('Private draft text')
  })
})
