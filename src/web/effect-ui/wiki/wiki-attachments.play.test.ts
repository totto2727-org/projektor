import { Effect, Schema } from 'effect'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Use the official Effect UI component harness and semantic HTML locators.
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official in-memory host exercises the production component without a DOM emulator.
import { TestHost } from 'effect/ui/testing'
import { describe, expect, test } from 'vite-plus/test'

import { Page } from '#contracts/web-schemas/wiki.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { WikiAttachments } from './wiki-attachments.ts'

const decodePage = Schema.decodeEffect(Schema.fromJsonString(Page))
const pageJson = `{
  "id":"page", "slug":"guide", "title":"Guide", "content":"notes", "parent_id":null,
  "project_id":null, "updated_at":1, "type":null, "tags":[], "status":null,
  "verified_at":null, "verified_by":null, "owners":[], "verify_interval":null, "freshness":null
}`
const attachment = { id: 'file', filename: 'notes.txt', contentType: 'text/plain', size: 5, createdAt: 1 }
const download = HtmlLocator.role('link', { name: attachment.filename })
const remove = HtmlLocator.role('button', { name: `Remove ${attachment.filename}` })
const upload = HtmlLocator.role('button', { name: 'Upload file', hidden: true })

const rendersReadOnlyAttachments = Effect.fn('test.wiki.rendersReadOnlyAttachments')(function* () {
  const page = yield* decodePage(pageJson)
  const play = yield* HtmlPlay.make(WikiAttachments, {
    page,
    attachments: [attachment],
    workspaceSlug: 'team',
    canWrite: false,
  })
  yield* play.expect(download).toHaveAttributes({ href: '/api/files/file?workspace=team', download: '' })
  yield* play.expect(remove).toBeAbsent()
  yield* play.expect(upload).toBeAbsent()
})

describe('wiki attachment picker', () => {
  test('a viewer can download without being offered upload or removal', async () => {
    const host = TestHost.layer()
    const program = rendersReadOnlyAttachments().pipe(Effect.scoped, Effect.provide(host))
    await expect(runTestEffect(program)).resolves.toBeUndefined()
  })
})
