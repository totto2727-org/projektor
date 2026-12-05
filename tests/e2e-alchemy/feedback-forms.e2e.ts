import { expect, test } from '@playwright/test'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { Schema } from 'effect'

import { HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { HTTP_SEE_OTHER } from '@/effect-ui/feedback/contract.ts'

import { createFixtureSuffix } from './reader-fixtures.ts'
import { readAcceptanceJson } from './response-json.ts'

const api = 'http://127.0.0.1:4392/api'
const workspace = 'projektor'
const headers = { 'X-Workspace-Slug': workspace }
const decodeSubmission = Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ id: Schema.String })))
const EMPTY = 0
const REVIEW_CHECKBOX = 'Select for batch review'
const CONVERT_CHECKBOX = 'Select for batch conversion'

type Submission = Readonly<{ id: string; body: string }>
type FeedbackBatch = Readonly<{
  projectId: string
  projectSlug: string
  sourceId: string
  first: Submission
  second: Submission
  third: Submission
}>

const submitFeedback = async (request: APIRequestContext, token: string, body: string): Promise<Submission> => {
  const response = await request.post(`${api}/feedback/submit`, {
    data: { body },
    headers: { Authorization: `Bearer ${token}` },
  })
  const json = await response.text()
  expect(response.status(), json).toBe(HTTP_CREATED)
  return { body, ...(await runTestEffect(decodeSubmission(json))) }
}

const createFeedbackBatch = async (request: APIRequestContext): Promise<FeedbackBatch> => {
  const session = await request.get('http://127.0.0.1:4392/auth/me')
  expect(session.status()).toBe(HTTP_OK)
  const suffix = createFixtureSuffix()
  const created = await request.post(`${api}/projects`, {
    data: { name: `Feedback project ${suffix}`, key: `F${suffix.toUpperCase()}` },
    headers,
  })
  expect(created.status(), await created.text()).toBe(HTTP_CREATED)
  const project = await readAcceptanceJson(created, 'project')
  const createdSource = await request.post(`${api}/projects/${project.id}/feedback-sources`, {
    data: { name: `Feedback batch ${suffix}` },
    headers,
  })
  expect(createdSource.status(), await createdSource.text()).toBe(HTTP_CREATED)
  const source = await readAcceptanceJson(createdSource, 'feedbackSource')
  const first = await submitFeedback(request, source.token, `First submission ${suffix}`)
  const second = await submitFeedback(request, source.token, `Second submission ${suffix}`)
  const third = await submitFeedback(request, source.token, `Third submission ${suffix}`)
  return { projectId: project.id, projectSlug: project.slug, sourceId: source.id, first, second, third }
}

const feedbackRow = (page: Page, body: string): Locator =>
  page.getByRole('article').filter({ has: page.getByText(body, { exact: true }) })

const sendSelected = async (
  page: Page,
  { label, action, ids }: Readonly<{ label: string; action: string; ids: Readonly<string[]> }>,
): Promise<URLSearchParams> => {
  const form = page.getByRole('form', { name: label })
  await expect(form).toHaveAttribute('action', action)
  const posted = page.waitForResponse((response) => {
    const { pathname, search } = new URL(response.url())
    return response.request().method() === 'POST' && `${pathname}${search}` === action
  })
  await form.getByRole('button', { name: label }).press('Enter')
  const response = await posted
  expect(await response.request().headerValue('origin')).toBe(new URL(response.url()).origin)
  expect(response.status()).toBe(HTTP_SEE_OTHER)
  const body = new URLSearchParams(response.request().postData() ?? '')
  expect(body.getAll('feedbackIds').toSorted()).toStrictEqual(ids.toSorted())
  return body
}

const reviewSelected = async (
  page: Page,
  { first, second, third, sourceId, projectId }: FeedbackBatch,
): Promise<void> => {
  const detail = `/feedback/${sourceId}`
  const scope = new URLSearchParams({ workspace, projectId })
  const newPath = `${detail}?${scope}&status=new`
  const opened = await page.goto(newPath)
  expect(opened?.status()).toBe(HTTP_OK)
  await expect(page.getByRole('checkbox', { name: REVIEW_CHECKBOX })).toHaveCount([first, second, third].length)
  await feedbackRow(page, first.body).getByRole('checkbox', { name: REVIEW_CHECKBOX }).check()
  await feedbackRow(page, second.body).getByRole('checkbox', { name: REVIEW_CHECKBOX }).check()
  const review = await sendSelected(page, {
    label: 'Mark selected as reviewed',
    action: `${detail}/review-selected?${scope}`,
    ids: [first.id, second.id],
  })
  expect(review.get('status')).toBe('new')
  await expect(page).toHaveURL(newPath)
  await expect(feedbackRow(page, first.body)).toHaveCount(EMPTY)
  await expect(feedbackRow(page, second.body)).toHaveCount(EMPTY)
  await expect(feedbackRow(page, third.body)).toBeVisible()
}

test.describe('Native feedback batch forms', () => {
  test.use({ javaScriptEnabled: false })

  test('reviews and combines only the checked submissions without JavaScript', async ({ page, request }) => {
    const batch = await createFeedbackBatch(request)
    await reviewSelected(page, batch)
    const { projectId, projectSlug, sourceId, first, second, third } = batch
    const scope = new URLSearchParams({ workspace, projectId })
    const detail = `/feedback/${sourceId}`
    const filters = page.getByRole('navigation', { name: 'Filter feedback by status' })
    await filters.getByRole('link', { name: 'All', exact: true }).click()
    await expect(feedbackRow(page, first.body).getByRole('heading', { name: 'Reviewed' })).toBeVisible()
    await expect(feedbackRow(page, second.body).getByRole('heading', { name: 'Reviewed' })).toBeVisible()
    await feedbackRow(page, second.body).getByRole('checkbox', { name: CONVERT_CHECKBOX }).check()
    await feedbackRow(page, third.body).getByRole('checkbox', { name: CONVERT_CHECKBOX }).check()
    await sendSelected(page, {
      label: 'Convert selected to one issue',
      action: `${detail}/convert-selected?${scope}`,
      ids: [second.id, third.id],
    })
    await expect(page).toHaveURL(`/projects/${projectSlug}/issues/1/2-feedback-items?workspace=${workspace}`)
    await expect(page.getByRole('heading', { name: '2 feedback items' })).toBeVisible()
    await page.goto(`${detail}?${scope}&status=actioned`)
    await expect(feedbackRow(page, first.body)).toHaveCount(EMPTY)
    await expect(feedbackRow(page, second.body).getByRole('link', { name: 'Open linked issue' })).toBeVisible()
    await expect(feedbackRow(page, third.body).getByRole('link', { name: 'Open linked issue' })).toBeVisible()
  })
})
