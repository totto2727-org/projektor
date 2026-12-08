import { afterAll, afterEach, assert, describe, expect, test } from '@effect/vitest'

import { HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { sqliteRowFields } from '#tests/sqlite-records.ts'
import { ATTACHMENT_UPLOAD_PATH } from '@/effect-ui/attachments/contract.ts'
import { HTTP_SEE_OTHER } from '@/effect-ui/issues/contract.ts'

import { wikiAttachmentRemovePath } from './wiki-paths.ts'
import { ORIGIN, makeWikiFixture, postForm } from './wiki-test-fixture.ts'

const scope = { workspaceSlug: 'team', projectId: '' }
const guide = '/wiki/guide?workspace=team&scope=workspace'
const fileName = 'Guide notes.txt'

const uploadTo = (id: string): RequestInit => {
  const body = new FormData()
  body.set('workspaceSlug', scope.workspaceSlug)
  body.set('entityType', 'wiki_page')
  body.set('entityId', id)
  body.set('file', new File(['notes'], fileName, { type: 'text/plain' }))
  return { method: 'POST', headers: { origin: ORIGIN, accept: 'text/html' }, body }
}

describe('wiki attachment HTTP contract', () => {
  const { closeDatabases, dispose, fixture } = makeWikiFixture()

  afterEach(closeDatabases)

  afterAll(dispose)

  test('rejects a slug sent in place of a stable page ID and a page outside the caller’s grants', async () => {
    const { request, db } = fixture()
    const slug = await request(ATTACHMENT_UPLOAD_PATH, uploadTo('guide'))
    const invisible = await request(ATTACHMENT_UPLOAD_PATH, uploadTo('hidden-page'))
    const persisted = db.sqlite.prepare('SELECT id FROM attachments').all()

    expect([slug.status, invisible.status]).toStrictEqual([HTTP_NOT_FOUND, HTTP_NOT_FOUND])
    expect(persisted).toStrictEqual([])
  })

  test('does not remove another page’s attachment or accept a stale form after write permission is revoked', async () => {
    const { request, db } = fixture()
    const metadata = db.sqlite.prepare('SELECT id, filename FROM attachments WHERE entity_id = ?')
    const created = await request(ATTACHMENT_UPLOAD_PATH, uploadTo('page'))

    expect({ status: created.status, location: created.headers.get('location') }).toStrictEqual({
      status: HTTP_SEE_OTHER,
      location: guide,
    })

    const attachmentId = metadata.get('page')?.id
    assert(isNonEmptyText(attachmentId))
    const foreign = await request(wikiAttachmentRemovePath(scope, 'child'), postForm({ attachmentId }))

    expect(foreign.status).toBe(HTTP_NOT_FOUND)

    db.sqlite.exec("UPDATE workspace_members SET role = 'viewer' WHERE user_id = 'user'")
    const staleRemoval = await request(wikiAttachmentRemovePath(scope, 'page'), postForm({ attachmentId }))
    const staleUpload = await request(ATTACHMENT_UPLOAD_PATH, uploadTo('page'))

    expect([staleRemoval.status, staleUpload.status]).toStrictEqual([HTTP_FORBIDDEN, HTTP_FORBIDDEN])

    const rows = metadata.all('page').map((row) => sqliteRowFields(row))

    expect(rows).toStrictEqual([{ id: attachmentId, filename: fileName }])
  })
})
