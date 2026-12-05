// @vitest-environment jsdom

import { Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'

import { CREATE_URL_ATTACHMENT_PATH, HTTP_SEE_OTHER, REMOVE_ATTACHMENT_PATH } from './contract.ts'
import { detailPath, fixture, formSubmission, parse } from './test-fixture.ts'

const reference = 'https://example.test/reference'
const linkedUrl = 'http://example.test/issue-resource?source=browser'
const urlInput = { url: linkedUrl, label: 'Issue reference' }
const otherIssuePath = '/projects/B/issues/1/second-project-issue?workspace=workspace'
const attachmentLinks = (page: Document): (string | null)[] =>
  Array.from(page.querySelectorAll('section[aria-label="Issue attachments"] a'), (link) => link.getAttribute('href'))

describe('native issue attachment actions', () => {
  test('persists an HTTP URL and its label, then removes it through the issue form', async () => {
    const { request } = fixture()
    const detail = await parse(await request(detailPath))
    const created = await request(
      CREATE_URL_ATTACHMENT_PATH,
      formSubmission(detail, CREATE_URL_ATTACHMENT_PATH, urlInput),
    )
    expect({ status: created.status, location: created.headers.get('location') }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      location: detailPath,
    })

    const updated = await parse(await request(detailPath))
    const link = updated.querySelector(`a[href="${linkedUrl}"]`)
    expect(link?.textContent).toBe(urlInput.label)
    const row = link?.closest('li')
    expect(row?.querySelector('button')?.getAttribute('aria-label')).toBe('Remove Issue reference')
    assert(Predicate.isNotNullish(row))
    const removed = await request(REMOVE_ATTACHMENT_PATH, formSubmission(row, REMOVE_ATTACHMENT_PATH, {}))
    const reloaded = await parse(await request(detailPath))
    expect({
      status: removed.status,
      location: removed.headers.get('location'),
      links: attachmentLinks(reloaded),
    }).toStrictEqual({ status: HTTP_SEE_OTHER, location: detailPath, links: [reference] })
  })

  test('rejects malformed, non-HTTP and cross-origin requests without changing existing attachments', async () => {
    const { request } = fixture()
    const detail = await parse(await request(detailPath))
    const wrongProtocol = formSubmission(detail, CREATE_URL_ATTACHMENT_PATH, { url: 'mailto:example@example.test' })
    const malformed = formSubmission(detail, CREATE_URL_ATTACHMENT_PATH, { url: 'https://[broken' })
    const foreignRemoval = {
      ...formSubmission(detail, REMOVE_ATTACHMENT_PATH, {}),
      headers: { origin: 'https://foreign.example.test' },
    }
    const foreignCreation = {
      ...formSubmission(detail, CREATE_URL_ATTACHMENT_PATH, urlInput),
      headers: { origin: 'https://foreign.example.test' },
    }
    const invalidUrl = await request(CREATE_URL_ATTACHMENT_PATH, malformed)
    const invalidProtocol = await request(CREATE_URL_ATTACHMENT_PATH, wrongProtocol)
    const blockedCreation = await request(CREATE_URL_ATTACHMENT_PATH, foreignCreation)
    const blockedRemoval = await request(REMOVE_ATTACHMENT_PATH, foreignRemoval)
    const reloaded = await parse(await request(detailPath))
    expect([invalidUrl.status, invalidProtocol.status, blockedCreation.status, blockedRemoval.status]).toStrictEqual([
      HTTP_BAD_REQUEST,
      HTTP_BAD_REQUEST,
      HTTP_FORBIDDEN,
      HTTP_FORBIDDEN,
    ])
    expect(attachmentLinks(reloaded)).toStrictEqual([reference])
  })

  test('cannot remove an attachment from a different issue or after the project grant becomes read-only', async () => {
    const { request, sqlite } = fixture()
    const detail = await parse(await request(detailPath))
    const original = formSubmission(detail, REMOVE_ATTACHMENT_PATH, {})
    const mismatched = formSubmission(detail, REMOVE_ATTACHMENT_PATH, { issueId: 'issue-b', projectId: 'project-b' })
    const create = formSubmission(detail, CREATE_URL_ATTACHMENT_PATH, urlInput)
    const otherIssue = await parse(await request(otherIssuePath))
    expect(otherIssue.querySelector('h1')?.textContent).toBe('Second project issue')
    const wrongIssue = await request(REMOVE_ATTACHMENT_PATH, mismatched)
    expect(wrongIssue.status).toBe(HTTP_NOT_FOUND)
    await expect(wrongIssue.text()).resolves.toContain('Attachment not found on this issue.')

    sqlite.exec("UPDATE group_project_grants SET role = 'viewer' WHERE project_id = 'project-a'")
    const blockedRemoval = await request(REMOVE_ATTACHMENT_PATH, original)
    const blockedCreation = await request(CREATE_URL_ATTACHMENT_PATH, create)
    expect([blockedRemoval.status, blockedCreation.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_FORBIDDEN])
    const reloaded = await parse(await request(detailPath))
    expect(attachmentLinks(reloaded)).toStrictEqual([reference])
  })
})
