import { expect, test } from '@playwright/test'
import type { Locator, Response } from '@playwright/test'

import { HTTP_OK } from '#contracts/http-status.ts'

const HTTP_SEE_OTHER = 303
const SESSION_PATH = '/auth/session'
const workspace = 'projektor'

test.use({ javaScriptEnabled: false })

const submitSession = async (button: Locator): Promise<Response> => {
  const submitted = button.page().waitForResponse((response) => {
    const request = response.request()
    return (
      new URL(request.url()).pathname === SESSION_PATH && request.method() === 'POST' && request.isNavigationRequest()
    )
  })
  await button.click()
  return submitted
}

test('cold desktop and mobile navigation keep the selected workspace', async ({ page }) => {
  const path = `/issues?workspace=${workspace}`
  const response = await page.goto(path)
  expect(response?.status()).toBe(HTTP_OK)
  const navigation = page.getByRole('navigation', { name: 'Application' })
  const disclosure = navigation.locator('details')
  await expect(disclosure.locator('summary')).toHaveText('Menu')
  await expect(disclosure).toHaveJSProperty('open', false)
  await expect(navigation.locator(':scope > ul a[aria-current="page"]')).toHaveAttribute('href', path)
  await expect(disclosure.locator('a[aria-current="page"]')).toHaveAttribute('href', path)
  const select = page.getByRole('combobox', { name: 'Workspace', exact: true })
  await expect(select).toHaveValue(workspace)
  await expect(select.locator('option').first()).toHaveText('All workspaces')
})

test('only the clicked session button submits its action', async ({ page }) => {
  const returnTo = `/?workspace=${workspace}`
  await page.goto(returnTo)
  const account = page.getByRole('banner').getByText('Account: e2e', { exact: true })
  const form = page.locator('form[action="/auth/session"]')
  await expect(form).toHaveAttribute('method', /^post$/iu)
  await account.click()
  const refreshedDocument = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() })
  const refreshed = await submitSession(form.getByRole('button', { name: 'Refresh session' }))
  expect(refreshed.status()).toBe(HTTP_SEE_OTHER)
  const refreshFields = new URLSearchParams(refreshed.request().postData() ?? '')
  expect(Object.fromEntries(refreshFields)).toStrictEqual({ action: 'login', redirect_url: returnTo })
  await refreshedDocument
  await account.click()
  const signedOut = await submitSession(form.getByRole('button', { name: 'Sign out' }))
  expect(signedOut.status()).toBe(HTTP_SEE_OTHER)
  const logoutFields = new URLSearchParams(signedOut.request().postData() ?? '')
  expect(logoutFields.getAll('action')).toStrictEqual(['logout'])
})

test('cold Help logs in through its native same-origin form and preserves the full return path', async ({ page }) => {
  const returnTo = '/help?next=%2Fissues'
  await page.goto(returnTo)
  const form = page.locator('form[action="/auth/session"]')
  await expect(form).toHaveAttribute('method', 'post')
  const response = await submitSession(form.getByRole('button', { name: 'Log in' }))
  expect(response.status()).toBe(HTTP_SEE_OTHER)
  const fields = new URLSearchParams(response.request().postData() ?? '')
  expect(Object.fromEntries(fields)).toStrictEqual({ action: 'login', redirect_url: returnTo })
  expect(response.headers().location).toBe(`/auth/login?${new URLSearchParams({ redirect_url: returnTo })}`)
})
