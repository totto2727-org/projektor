import { JSDOM } from 'jsdom'
import { assert, afterAll, afterEach, describe, expect, onTestFinished, test } from 'vite-plus/test'

import { HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { ATTACHMENT_UPLOAD_PATH } from '@/effect-ui/attachments/contract.ts'
import { HTTP_SEE_OTHER } from '@/effect-ui/issues/contract.ts'

import { wikiAttachmentRemovePath } from './wiki-paths.ts'
import { ORIGIN, makeWikiFixture, postForm } from './wiki-test-fixture.ts'

const scope = { workspaceSlug: 'team', projectId: '' }
const guide = '/wiki/guide?workspace=team&scope=workspace'
const fileName = 'Guide notes.txt'
const attachmentSection = '[aria-label="Wiki attachments"]'
const page = async (response: Response): Promise<Document> => {
  const { window } = new JSDOM()
  onTestFinished(() => {
    window.close()
  })
  return new window.DOMParser().parseFromString(await response.text(), 'text/html')
}
const uploadForm = (): FormData => {
  const form = new FormData()
  form.set('workspaceSlug', scope.workspaceSlug)
  form.set('entityType', 'wiki_page')
  form.set('file', new File(['notes'], fileName, { type: 'text/plain' }))
  return form
}

const uploadTo = (id: string): RequestInit => {
  const body = uploadForm()
  body.set('entityId', id)
  return { method: 'POST', headers: { origin: ORIGIN, accept: 'text/html' }, body }
}

describe('wiki attachment HTTP contract', () => {
  const { closeDatabases, dispose, fixture } = makeWikiFixture()

  afterEach(closeDatabases)

  afterAll(dispose)

  test('rejects a slug sent in place of a stable page ID and a page outside the caller’s grants', async () => {
    const { request } = fixture()
    const slug = await request(ATTACHMENT_UPLOAD_PATH, uploadTo('guide'))
    const invisible = await request(ATTACHMENT_UPLOAD_PATH, uploadTo('hidden-page'))
    const result = await page(await request(guide))
    expect([slug.status, invisible.status]).toStrictEqual([HTTP_NOT_FOUND, HTTP_NOT_FOUND])
    expect(result.querySelector(`${attachmentSection} a`)?.textContent).toBeUndefined()
  })

  test('does not remove another page’s attachment or accept a stale form after write permission is revoked', async () => {
    const { request, db } = fixture()
    const created = await request(ATTACHMENT_UPLOAD_PATH, uploadTo('page'))
    expect({ status: created.status, location: created.headers.get('location') }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      location: guide,
    })
    const result = await page(await request(guide))
    const attachmentId = result.querySelector<HTMLInputElement>('input[name="attachmentId"]')?.value
    assert(isNonEmptyText(attachmentId))
    const foreign = await request(wikiAttachmentRemovePath(scope, 'child'), postForm({ attachmentId }))
    expect(foreign.status).toBe(HTTP_NOT_FOUND)

    db.sqlite.exec("UPDATE workspace_members SET role = 'viewer' WHERE user_id = 'user'")
    const staleRemoval = await request(wikiAttachmentRemovePath(scope, 'page'), postForm({ attachmentId }))
    const staleUpload = await request(ATTACHMENT_UPLOAD_PATH, uploadTo('page'))
    expect([staleRemoval.status, staleUpload.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_FORBIDDEN])
    const viewed = await page(await request(guide))
    expect(viewed.querySelector(`${attachmentSection} a[download]`)?.textContent).toBe(fileName)
    expect(viewed.querySelectorAll(`${attachmentSection} form`)).toHaveLength(0)
  })
})
