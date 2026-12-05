import { Predicate } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'

import { CREATE_URL_ATTACHMENT_PATH, HTTP_SEE_OTHER, REMOVE_ATTACHMENT_PATH } from './contract.ts'
import { detailPath, fixture, formPost, issueIdentity, sectionMarkup, readPage } from './test-fixture.ts'

const reference = 'https://example.test/reference'
const linkedUrl = 'http://example.test/issue-resource?source=browser'
const urlInput = { url: linkedUrl, label: 'Issue reference' }
const otherIssuePath = '/projects/B/issues/1/second-project-issue?workspace=workspace'
const attachmentSection = (html: string): string => sectionMarkup(html, 'aria-label="Issue attachments"')
const attachmentLinks = (html: string): (string | undefined)[] =>
  Array.from(attachmentSection(html).matchAll(/<a\b[^>]* href="(?<href>[^"]+)"/gu), (match) => match.groups?.href)
const existingAttachment = { ...issueIdentity, attachmentId: 'file-a' }

describe('native issue attachment actions', () => {
  test('persists an HTTP URL and its label, then removes it through the issue form', async () => {
    const { request, sqlite } = fixture()
    const detail = await readPage(request(detailPath))
    const created = await request(
      CREATE_URL_ATTACHMENT_PATH,
      formPost(detail, CREATE_URL_ATTACHMENT_PATH, { identity: issueIdentity, fields: urlInput }),
    )
    expect({ status: created.status, location: created.headers.get('location') }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      location: detailPath,
    })

    const updated = await readPage(request(detailPath))
    const row = attachmentSection(updated)
      .matchAll(/<li\b[^>]*>.*?<\/li>/gsu)
      .find(([markup]) => markup.includes(`href="${linkedUrl}">${urlInput.label}</a>`))?.[0]
    assert(Predicate.isString(row))
    expect(row).toMatch(/<button\b[^>]* aria-label="Remove Issue reference"/u)
    const attachmentId = sqlite.prepare('SELECT id FROM attachments WHERE url = ?').get(linkedUrl)?.id
    assert(Predicate.isString(attachmentId))
    const removed = await request(
      REMOVE_ATTACHMENT_PATH,
      formPost(row, REMOVE_ATTACHMENT_PATH, {
        identity: {
          ...issueIdentity,
          attachmentId,
        },
      }),
    )
    const reloaded = await readPage(request(detailPath))
    expect({
      status: removed.status,
      location: removed.headers.get('location'),
      links: attachmentLinks(reloaded),
    }).toStrictEqual({ status: HTTP_SEE_OTHER, location: detailPath, links: [reference] })
  })

  test('rejects malformed, non-HTTP and cross-origin requests without changing existing attachments', async () => {
    const { request } = fixture()
    const detail = await readPage(request(detailPath))
    const wrongProtocol = formPost(detail, CREATE_URL_ATTACHMENT_PATH, {
      identity: issueIdentity,
      fields: {
        url: 'mailto:example@example.test',
      },
    })
    const malformed = formPost(detail, CREATE_URL_ATTACHMENT_PATH, {
      identity: issueIdentity,
      fields: { url: 'https://[broken' },
    })
    const foreignRemoval = {
      ...formPost(detail, REMOVE_ATTACHMENT_PATH, { identity: existingAttachment }),
      headers: { origin: 'https://foreign.example.test' },
    }
    const foreignCreation = {
      ...formPost(detail, CREATE_URL_ATTACHMENT_PATH, { identity: issueIdentity, fields: urlInput }),
      headers: { origin: 'https://foreign.example.test' },
    }
    const invalidUrl = await request(CREATE_URL_ATTACHMENT_PATH, malformed)
    const invalidProtocol = await request(CREATE_URL_ATTACHMENT_PATH, wrongProtocol)
    const blockedCreation = await request(CREATE_URL_ATTACHMENT_PATH, foreignCreation)
    const blockedRemoval = await request(REMOVE_ATTACHMENT_PATH, foreignRemoval)
    const reloaded = await readPage(request(detailPath))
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
    const detail = await readPage(request(detailPath))
    const original = formPost(detail, REMOVE_ATTACHMENT_PATH, { identity: existingAttachment })
    const mismatched = formPost(detail, REMOVE_ATTACHMENT_PATH, {
      identity: existingAttachment,
      fields: {
        issueId: 'issue-b',
        projectId: 'project-b',
      },
    })
    const create = formPost(detail, CREATE_URL_ATTACHMENT_PATH, { identity: issueIdentity, fields: urlInput })
    const otherIssue = await readPage(request(otherIssuePath))
    expect(otherIssue).toMatch(/<h1\b[^>]*>Second project issue<\/h1>/u)
    const wrongIssue = await request(REMOVE_ATTACHMENT_PATH, mismatched)
    expect(wrongIssue.status).toBe(HTTP_NOT_FOUND)
    await expect(wrongIssue.text()).resolves.toContain('Attachment not found on this issue.')

    sqlite.exec("UPDATE group_project_grants SET role = 'viewer' WHERE project_id = 'project-a'")
    const blockedRemoval = await request(REMOVE_ATTACHMENT_PATH, original)
    const blockedCreation = await request(CREATE_URL_ATTACHMENT_PATH, create)
    expect([blockedRemoval.status, blockedCreation.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_FORBIDDEN])
    const reloaded = await readPage(request(detailPath))
    expect(attachmentLinks(reloaded)).toStrictEqual([reference])
  })
})
