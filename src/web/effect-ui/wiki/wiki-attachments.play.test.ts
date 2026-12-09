import { describe, expect, test } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { TestHost } from 'effect/ui/testing'

import { Page } from '#contracts/web-schemas/wiki.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { WikiAttachments } from './wiki-attachments.ts'

const decodePage = Schema.decodeEffect(Schema.fromJsonString(Page))
const pageJson = `{
  "id":"page", "slug":"guide", "title":"Guide", "content":"notes", "updated_at":1, "tags":[], "owners":[]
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
    // oxlint-disable-next-line rules/no-effect-provide -- Mount the attachment picker in the Effect UI test host for this viewer.
    const program = rendersReadOnlyAttachments().pipe(Effect.scoped, Effect.provide(host))

    await expect(runTestEffect(program)).resolves.toBeUndefined()
  })
})
