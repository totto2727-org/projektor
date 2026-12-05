import { Array, Schema } from 'effect'
import type { View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Attachment, Page } from '#contracts/web-schemas/wiki.ts'
import { AttachmentUploadForm } from '@/effect-ui/attachments/upload-page.ts'
import { formatBytes } from '@/lib/file-size.ts'

import { wikiAttachmentRemovePath } from './wiki-paths.ts'

const Props = Schema.Struct({
  page: Page,
  attachments: Schema.Array(Attachment),
  workspaceSlug: Schema.String,
  canWrite: Schema.Boolean,
})
type AttachmentPanelProps = typeof Props.Type
// oxlint-disable-next-line eslint/id-length -- H is the upstream type of the native HTML builder.
type HtmlBuilder = Html.H<never>

const removeForm = (html: HtmlBuilder, path: string, item: typeof Attachment.Type): View.Content<never> =>
  html.form.attrs({ action: path, method: 'post' }).children(
    html.input.attrs({ type: 'hidden', name: 'attachmentId', value: item.id }),
    html.button
      .class('btn btn-outline')
      .attrs({ type: 'submit', 'aria-label': `Remove ${item.filename}` })
      .children('Remove'),
  )

const attachmentRow = (
  html: HtmlBuilder,
  props: AttachmentPanelProps,
  item: typeof Attachment.Type,
): View.Content<never> => {
  const { workspaceSlug, page, canWrite } = props
  const scoped = { workspaceSlug, projectId: page.project_id ?? '' }
  const path = `/api/files/${encodeURIComponent(item.id)}?${new URLSearchParams({ workspace: workspaceSlug })}`
  return html.li
    .key(item.id)
    .class('flex flex-wrap items-center gap-2 rounded-md border border-border p-2')
    .children(
      html.a.class('min-w-0 break-all underline').attrs({ href: path, download: '' }).children(item.filename),
      html.span.class('text-sm text-text-muted').children(formatBytes(item.size)),
      html.span.class('text-sm text-text-muted').children(page.content.includes(item.id) ? 'In page' : 'Unreferenced'),
      canWrite ? removeForm(html, wikiAttachmentRemovePath(scoped, page.id), item) : undefined,
    )
}

export const WikiAttachments = Html.component({
  name: 'ProjektorWikiAttachments',
  props: Props,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { props } = html
    const { page, attachments, workspaceSlug, canWrite } = props
    const picker = canWrite
      ? html.details.children(
          html.summary.class('cursor-pointer').children('Attach file'),
          AttachmentUploadForm(html, { props: { workspaceSlug, entityType: 'wiki_page', entityId: page.id } }),
        )
      : undefined
    return html.section
      .class('mt-6 grid gap-3')
      .attr('aria-label', 'Wiki attachments')
      .children(
        html.h2.class('text-lg font-semibold').children('Attachments'),
        Array.isReadonlyArrayNonEmpty(attachments)
          ? html.ul.class('grid gap-2').children(attachments.map((item) => attachmentRow(html, props, item)))
          : html.p.children('No attachments.'),
        picker,
      )
  },
})
