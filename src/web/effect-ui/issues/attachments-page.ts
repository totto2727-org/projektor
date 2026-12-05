import { Array, Schema } from 'effect'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes its native HTML components here.
import { Html } from 'effect/ui/html'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { AttachmentsSchema } from '#contracts/web-schemas/issues.ts'
import { AttachmentUploadForm } from '@/effect-ui/attachments/upload-page.ts'

const Props = Schema.Struct({
  workspaceSlug: Schema.String,
  issueId: Schema.String,
  attachments: AttachmentsSchema,
  canEdit: Schema.Boolean,
})
const Model = Schema.Struct({})
type Attachment = (typeof AttachmentsSchema.Type)[number]
const wikiAttachmentPath = /^\/wiki\/[^/?#]+$/u

const externalAttachmentHref = (value: unknown): string | undefined => {
  const parsed = isNonEmptyText(value) ? URL.parse(value) : undefined
  return parsed?.protocol === 'https:' || parsed?.protocol === 'http:' ? parsed.href : undefined
}

const attachmentDisplay = (
  attachment: Attachment,
  workspace: string,
): { label: string; href?: string; download?: string } => {
  const { kind, filename, url, wikiPage, id } = attachment
  if (kind === 'url') {
    return { label: filename || 'External attachment', href: externalAttachmentHref(url) }
  }
  const query = new URLSearchParams({ workspace })
  if (kind === 'wiki_ref') {
    return wikiPage && wikiAttachmentPath.test(wikiPage.url)
      ? { label: wikiPage.title || 'Wiki page', href: `${wikiPage.url}?${query}` }
      : { label: 'Wiki page unavailable' }
  }
  return {
    label: filename || 'Download attachment',
    href: `/api/files/${encodeURIComponent(id)}?${query}`,
    download: '',
  }
}

export const IssueAttachments = Html.component({
  name: 'ProjektorIssueAttachments',
  props: Props,
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const { workspaceSlug, issueId, attachments, canEdit } = html.props
    const heading = html.h2.class('text-lg font-semibold').children('Attachments')
    const entries = attachments.map((attachment) => {
      const { label, href, download } = attachmentDisplay(attachment, workspaceSlug)
      const entry = isNonEmptyText(href)
        ? html.a.class('break-words underline').attrs({ href, download }).children(label)
        : html.span.class('break-words text-text-muted').children(label)
      return html.li.key(attachment.id).children(entry)
    })
    const list = Array.isReadonlyArrayNonEmpty(entries)
      ? html.ul.class('list-disc space-y-1 pl-5').children(entries)
      : html.p.children('No attachments.')
    const upload = canEdit
      ? AttachmentUploadForm(html, { props: { workspaceSlug, entityType: 'issue', entityId: issueId } })
      : undefined
    return html.section.class('space-y-2').attr('aria-label', 'Issue attachments').children(heading, list, upload)
  },
})
