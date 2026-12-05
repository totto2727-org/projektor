import { Array, Schema } from 'effect'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes its native HTML components here.
import { Html } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect supplies the native button in its Kit entry point.
import { Button } from 'effect/ui/kit'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { AttachmentsSchema } from '#contracts/web-schemas/issues.ts'
import { AttachmentUploadForm } from '@/effect-ui/attachments/upload-page.ts'

import { CREATE_URL_ATTACHMENT_PATH, MAX_URL_ATTACHMENT_LABEL_LENGTH, REMOVE_ATTACHMENT_PATH } from './contract.ts'
import { issueControl, issueSubmit } from './styles.ts'

const Props = Schema.Struct({
  workspaceSlug: Schema.String,
  projectId: Schema.String,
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
    const href = externalAttachmentHref(url)
    return { label: isNonEmptyText(filename) ? filename : (href ?? 'External attachment'), href }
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
    const { workspaceSlug, projectId, issueId, attachments, canEdit } = html.props
    const identity = (): ReturnType<typeof html.input.attrs>[] => [
      html.input.attrs({ type: 'hidden', name: 'workspaceSlug', value: workspaceSlug }),
      html.input.attrs({ type: 'hidden', name: 'projectId', value: projectId }),
      html.input.attrs({ type: 'hidden', name: 'issueId', value: issueId }),
    ]
    const heading = html.h2.class('text-lg font-semibold').children('Attachments')
    const entries = attachments.map((attachment) => {
      const { label, href, download } = attachmentDisplay(attachment, workspaceSlug)
      const entry = isNonEmptyText(href)
        ? html.a.class('min-w-0 wrap-anywhere underline').attrs({ href, download }).children(label)
        : html.span.class('min-w-0 wrap-anywhere text-text-muted').children(label)
      const remove = canEdit
        ? html.form.attrs({ method: 'post', action: REMOVE_ATTACHMENT_PATH }).children(
            identity(),
            html.input.attrs({ type: 'hidden', name: 'attachmentId', value: attachment.id }),
            Button(html, { props: { type: 'submit' } })
              .class(`${issueSubmit} min-h-12 text-sm`)
              .attr('aria-label', `Remove ${label}`)
              .children('Remove'),
          )
        : undefined
      return html.li
        .key(attachment.id)
        .children(html.div.class('flex flex-wrap items-center gap-x-3').children(entry, remove))
    })
    const list = Array.isReadonlyArrayNonEmpty(entries)
      ? html.ul.class('list-disc space-y-1 pl-5').children(entries)
      : html.p.children('No attachments.')
    const upload = canEdit
      ? AttachmentUploadForm(html, { props: { workspaceSlug, entityType: 'issue', entityId: issueId } })
      : undefined
    const urlForm = canEdit
      ? html.form
          .class('grid gap-2')
          .attrs({ method: 'post', action: CREATE_URL_ATTACHMENT_PATH, 'aria-label': 'Attach an external URL' })
          .children(
            identity(),
            html.label.class('grid gap-1').children(
              'URL',
              html.input.class(`${issueControl} min-h-12`).attrs({
                type: 'url',
                name: 'url',
                required: '',
                autocomplete: 'url',
                autocapitalize: 'none',
                spellcheck: 'false',
              }),
            ),
            html.label.class('grid gap-1').children(
              'Label (optional)',
              html.input.class(`${issueControl} min-h-12`).attrs({
                name: 'label',
                maxlength: `${MAX_URL_ATTACHMENT_LABEL_LENGTH}`,
              }),
            ),
            Button(html, { props: { type: 'submit' } })
              .class(`${issueSubmit} min-h-12 justify-self-start`)
              .children('Add URL'),
          )
      : undefined
    return html.section
      .class('space-y-4')
      .attr('aria-label', 'Issue attachments')
      .children(heading, list, upload, urlForm)
  },
})
