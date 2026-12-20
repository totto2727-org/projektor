import { assert, describe, expect, test } from '@effect/vitest'
import { Predicate } from 'effect'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'

import { CREATE_URL_ATTACHMENT_PATH, HTTP_SEE_OTHER, REMOVE_ATTACHMENT_PATH } from './contract.ts'
import { detailPath, fixture, postFields, issueIdentity, readPage } from './test-fixture.ts'
import type { Fixture } from './test-fixture.ts'

const reference = 'https://example.test/reference'
const linkedUrl = 'http://example.test/issue-resource?source=browser'
const urlInput = { url: linkedUrl, label: 'Issue reference' }
const otherIssuePath = '/projects/B/issues/1/second-project-issue?workspace=workspace'
const storedUrls = (sqlite: Fixture['sqlite']): unknown[] =>
  sqlite
    .prepare("SELECT url FROM attachments WHERE entity_type = 'issue' AND entity_id = 'issue-a' ORDER BY id")
    .all()
    .map(({ url }) => url)
const existingAttachment = { ...issueIdentity, attachmentId: 'file-a' }

describe('native issue attachment actions', () => {
  test('persists an HTTP URL and its label, then removes it using the issue endpoint', async () => {
    const { request, sqlite } = fixture()
    const created = await request(CREATE_URL_ATTACHMENT_PATH, postFields({ ...issueIdentity, ...urlInput }))

    expect({ status: created.status, location: created.headers.get('location') }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      location: detailPath,
    })

    const updated = await readPage(request(detailPath))

    expect({
      link: updated.includes(`href="${linkedUrl}">${urlInput.label}</a>`),
      removable: updated.includes('aria-label="Remove Issue reference"'),
    }).toStrictEqual({ link: true, removable: true })

    const attachmentId = sqlite.prepare('SELECT id FROM attachments WHERE url = ?').get(linkedUrl)?.id
    assert(Predicate.isString(attachmentId))
    const removed = await request(
      REMOVE_ATTACHMENT_PATH,
      postFields({
        ...issueIdentity,
        attachmentId,
      }),
    )

    expect({
      status: removed.status,
      location: removed.headers.get('location'),
      links: storedUrls(sqlite),
    }).toStrictEqual({ status: HTTP_SEE_OTHER, location: detailPath, links: [reference] })
  })

  test('rejects malformed, non-HTTP and cross-origin requests without changing existing attachments', async () => {
    const { request, sqlite } = fixture()
    const wrongProtocol = postFields({ ...issueIdentity, url: 'mailto:example@example.test' })
    const malformed = postFields({ ...issueIdentity, url: 'https://[broken' })
    const foreignRemoval = postFields(existingAttachment, 'https://foreign.example.test')
    const foreignCreation = postFields({ ...issueIdentity, ...urlInput }, 'https://foreign.example.test')
    const invalidUrl = await request(CREATE_URL_ATTACHMENT_PATH, malformed)
    const invalidProtocol = await request(CREATE_URL_ATTACHMENT_PATH, wrongProtocol)
    const blockedCreation = await request(CREATE_URL_ATTACHMENT_PATH, foreignCreation)
    const blockedRemoval = await request(REMOVE_ATTACHMENT_PATH, foreignRemoval)

    expect([invalidUrl.status, invalidProtocol.status, blockedCreation.status, blockedRemoval.status]).toStrictEqual([
      HTTP_BAD_REQUEST,
      HTTP_BAD_REQUEST,
      HTTP_FORBIDDEN,
      HTTP_FORBIDDEN,
    ])
    expect(storedUrls(sqlite)).toStrictEqual([reference])
  })

  test('cannot remove an attachment from a different issue or after the project grant becomes read-only', async () => {
    const { request, sqlite } = fixture()
    const original = postFields(existingAttachment)
    const mismatched = postFields({ ...existingAttachment, issueId: 'issue-b', projectId: 'project-b' })
    const create = postFields({ ...issueIdentity, ...urlInput })
    const otherIssue = await readPage(request(otherIssuePath))

    expect(otherIssue).toMatch(/<h1\b[^>]*>Second project issue<\/h1>/u)

    const wrongIssue = await request(REMOVE_ATTACHMENT_PATH, mismatched)

    expect(wrongIssue.status).toBe(HTTP_NOT_FOUND)
    await expect(wrongIssue.text()).resolves.toContain('Attachment not found on this issue.')

    sqlite.exec("UPDATE group_project_grants SET role = 'viewer' WHERE project_id = 'project-a'")
    const blockedRemoval = await request(REMOVE_ATTACHMENT_PATH, original)
    const blockedCreation = await request(CREATE_URL_ATTACHMENT_PATH, create)

    expect([blockedRemoval.status, blockedCreation.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_FORBIDDEN])
    expect(storedUrls(sqlite)).toStrictEqual([reference])
  })
})
