import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

const homepage = '/?workspace=projektor'
const title = 'First issue'
const draft = 'Unsaved <draft> & notes'
const editName = 'Edit issue title and description'
const badRequest = 400
const seeOther = 303

test.use({ javaScriptEnabled: false })

const enter = async (control: Locator): Promise<void> => {
  await control.focus()
  await control.press('Enter')
}

const submit = async (control: Locator): Promise<number> => {
  const response = control
    .page()
    .waitForResponse((reply) => reply.request().isNavigationRequest() && reply.request().method() === 'POST')
  await enter(control)
  const posted = await response
  return posted.status()
}

const create = async (page: Page, device: string): Promise<void> => {
  await page.goto(homepage)
  await enter(page.getByRole('link', { name: 'Skip to content', exact: true }))
  await expect(page.locator('#projektor-app')).toBeFocused()
  await enter(page.getByText('New project', { exact: true }))
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(`Navigation ${device}`)
  await page.getByRole('textbox', { name: /^Key/u }).fill(`NAV${device.toUpperCase()}`)
  expect(await submit(page.getByRole('button', { name: 'Create project', exact: true }))).toBe(seeOther)
  await enter(page.getByRole('navigation', { name: 'Project' }).getByRole('link', { name: 'Issues', exact: true }))
  await enter(page.getByText('New issue', { exact: true }))
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title)
  expect(await submit(page.getByRole('button', { name: 'Create issue', exact: true }))).toBe(seeOther)
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
}

const invalid = async (page: Page): Promise<void> => {
  const initial = page.url()
  await enter(page.getByText('Edit title and description', { exact: true }))
  const form = page.getByRole('form', { name: editName, exact: true })
  const field = form.getByRole('textbox', { name: 'Title', exact: true })
  await field.fill('')
  const save = form.getByRole('button', { name: 'Save changes', exact: true })
  await enter(save)
  await expect(field).toBeFocused()
  await expect(form.locator('input:invalid')).toHaveAttribute('name', 'title')
  await expect(page).toHaveURL(initial)
  await field.fill('   ')
  const body = form.getByRole('textbox', { name: 'Description (Markdown)', exact: true })
  await body.fill(draft)
  expect(await submit(save)).toBe(badRequest)
  await expect(form.getByRole('alert')).toBeVisible()
  await expect(field).toHaveValue('   ')
  await expect(body).toHaveValue(draft)
  await expect(form.getByRole('link', { name: 'Cancel and return to issue' })).toHaveAttribute(
    'href',
    new URL(initial).pathname + new URL(initial).search,
  )
}

test('cold keyboard submissions separate unsaved drafts from published issues', async ({ page, context }, info) => {
  await create(page, info.project.name)
  const old = page.url()
  await invalid(page)
  const other = await context.newPage()
  await other.goto(old)
  await expect(other.getByRole('heading', { name: title, exact: true })).toBeVisible()
  const source = other.locator('form[action="/issues/edit"] textarea[name="body"]')
  await expect(source).toHaveValue('')
  const form = page.getByRole('form', { name: editName, exact: true })
  await form.getByRole('textbox', { name: 'Title', exact: true }).fill('Renamed: issue!')
  expect(await submit(form.getByRole('button', { name: 'Save changes', exact: true }))).toBe(seeOther)
  await expect(page).toHaveURL(old.replace('/first-issue?', '/renamed-issue?'))
  await other.reload()
  await expect(other).toHaveURL(old)
  await expect(other.getByRole('heading', { name: 'Renamed: issue!', exact: true })).toBeVisible()
  await expect(source).toHaveValue(draft)
  await expect(other.locator('#projektor-markdown-issue')).toHaveText('Unsaved & notes')
})
