import { Schema } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes its native document head and HTML helpers here.
import { Html, HtmlHead } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect supplies the native button in its Kit entry point.
import { Button } from 'effect/ui/kit'

import { BYTES_PER_MEBIBYTE } from '#contracts/file-limits.ts'
import { MAX_SERVER_FUNCTION_UPLOAD_BYTES } from '@/attachments.ts'

import { ATTACHMENT_UPLOAD_PATH, UploadTargetSchema } from './contract.ts'

const maxRequestMiB = MAX_SERVER_FUNCTION_UPLOAD_BYTES / BYTES_PER_MEBIBYTE

export const AttachmentUploadForm = Html.component({
  name: 'ProjektorAttachmentUploadForm',
  props: UploadTargetSchema,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, entityType, entityId } = html.props
    const identity = [
      html.input.attrs({ type: 'hidden', name: 'workspaceSlug', value: workspaceSlug }),
      html.input.attrs({ type: 'hidden', name: 'entityType', value: entityType }),
      html.input.attrs({ type: 'hidden', name: 'entityId', value: entityId }),
    ]
    const label = html.label.attr('for', 'attachment-upload-file').children('File')
    const file = html.input.attrs({
      id: 'attachment-upload-file',
      type: 'file',
      name: 'file',
      required: '',
      'aria-describedby': 'attachment-upload-limit',
    })
    const limit = html.p
      .attrs({ id: 'attachment-upload-limit' })
      .class('text-sm text-text-muted')
      .children(`The upload limit is ${maxRequestMiB} MiB, including form data.`)
    const button = Button(html, { props: { type: 'submit' } })
      .class('justify-self-start rounded-md border border-border px-3 py-2')
      .children('Upload file')
    return html.form
      .class('grid gap-2')
      .attrs({
        action: ATTACHMENT_UPLOAD_PATH,
        method: 'post',
        enctype: 'multipart/form-data',
        'aria-label': 'Upload attachment',
      })
      .children(identity, label, file, limit, button)
  },
})

export const AttachmentUploadFailure = Html.component({
  name: 'ProjektorAttachmentUploadFailure',
  props: Schema.Struct({ message: Schema.String, back: Schema.String, target: Schema.optional(UploadTargetSchema) }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title('Attachment not uploaded · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const { message, back, target } = html.props
    const heading = html.h1.children('Attachment not uploaded')
    const notice = html.p.attr('role', 'alert').children(message)
    const form = target ? AttachmentUploadForm(html, { props: target }) : undefined
    const link = html.a.attr('href', back).children('Go back')
    return html.main.attr('id', 'main-content').children(heading, notice, form, link)
  },
})
