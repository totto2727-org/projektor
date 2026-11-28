'use client'

import { Fragment, useMemo } from 'react'
import type { JSX } from 'react'

import { hasMultipleItems } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'
import { Select } from '@/components/ui/select.tsx'
import type { SelectOption } from '@/components/ui/select.tsx'
import { formatTimestamp } from '@/features/timestamp.ts'

import type { Attachment } from './attachment-entry.tsx'
import { AttachmentsPanel } from './attachments-panel.tsx'
import { LazyMarkdownEditor as MarkdownEditor } from './lazy-markdown-editor.tsx'
import { RevisionsHistory } from './revisions-history.tsx'
import type { WikiRevision } from './revisions-history.tsx'
import { WikiMetadataCard } from './wiki-metadata-card.tsx'
import { PageHeader } from './wiki-page-action-menu.tsx'
import { CreatePageForm } from './wiki-page-creation.tsx'
import type { WikiPageCreation } from './wiki-page-creation.tsx'
import type { WikiPageLoadState } from './wiki-page-data.ts'
import type { ServerDraft, WikiPageData } from './wiki-page-model.ts'
import { usePublicViewer } from './wiki-seed-context.ts'

const FIRST_INNER_BREADCRUMB = 1
const LAST_BREADCRUMB_SLICE_END = -1
const LAST_INDEX_OFFSET = 1
const FIRST_HEADING_LEVEL = 1
const TOC_PADDING_PER_LEVEL_REM = 0.75
const TOC_BASE_PADDING_REM = 0.5

export interface FlatEntry {
  id: string
  slug: string
  title: string
  parentId: string | undefined
}

export interface TocItem {
  level: number
  text: string
  id: string
}

const BREADCRUMB_BUTTON_CLASS = [
  'bg-transparent border-none cursor-pointer text-text-muted text-[0.8rem] p-0',
  'underline decoration-transparent hover:text-accent hover:decoration-accent',
].join(' ')

const PageBreadcrumbs = ({
  breadcrumbs,
  onNavigate,
}: {
  breadcrumbs: FlatEntry[]
  onNavigate: (slug: string) => void
}): undefined | JSX.Element => {
  if (!hasMultipleItems(breadcrumbs)) {
    return undefined
  }
  return (
    <nav
      className='wiki-breadcrumb text-[0.8rem] text-text-muted mb-3 flex flex-wrap gap-1 items-center'
      aria-label='Breadcrumb'
    >
      <button
        type='button'
        className={BREADCRUMB_BUTTON_CLASS}
        // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- The breadcrumb invokes the current navigation callback with the current root slug.
        onClick={() => {
          onNavigate(breadcrumbs[0].slug)
        }}
      >
        Home
      </button>
      {breadcrumbs.slice(FIRST_INNER_BREADCRUMB, LAST_BREADCRUMB_SLICE_END).map((crumb) => (
        /*
         * PROJ-806: the key belongs on the list item itself (this fragment), not a
         * DOM node nested inside it — Preact reconciles the fragment's children by
         * their position, not the key on a descendant, so a key here (rather than on
         * the button) is what actually makes each breadcrumb crumb identifiable
         * across re-renders when the list changes.
         */
        <Fragment key={crumb.id}>
          <span>›</span>
          <button
            type='button'
            className={BREADCRUMB_BUTTON_CLASS}
            // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- Each breadcrumb invokes the current callback with its own slug.
            onClick={() => {
              onNavigate(crumb.slug)
            }}
          >
            {crumb.title}
          </button>
        </Fragment>
      ))}
      <span>›</span>
      <span className='text-text-base'>{breadcrumbs[breadcrumbs.length - LAST_INDEX_OFFSET].title}</span>
    </nav>
  )
}

const MovePageForm = ({
  options,
  value,
  saving,
  error,
  onChange,
  onSubmit,
  onCancel,
}: {
  options: SelectOption[]
  value: string
  saving: boolean
  error: string | undefined
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
}): JSX.Element => {
  const renderMoveParentSelect = (): JSX.Element => (
    <div className='min-w-[220px]'>
      <Select value={value} options={options} ariaLabel='New parent page' onChange={onChange} />
    </div>
  )

  return (
    <div className='mb-4 p-3 border border-border rounded bg-surface'>
      <p className='m-0 mb-2 text-sm font-medium text-text-base'>Move to a new parent page</p>
      {isNonEmptyText(error) && (
        <p role='alert' className='text-danger-text mb-2 text-sm'>
          {error}
        </p>
      )}
      <div className='flex flex-wrap gap-2 items-center'>
        {renderMoveParentSelect()}
        <Button variant='primary' size='sm' onClick={onSubmit} disabled={saving}>
          {saving ? 'Moving…' : 'Move'}
        </Button>
        <Button variant='outline' size='sm' onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

const TOC_LINK_BASE_CLASS = 'block py-[0.2rem] no-underline border-l-2 transition-[color,border-color] duration-150'
const TOC_LINK_ACTIVE_CLASS = 'text-accent border-accent font-medium'
const TOC_LINK_INACTIVE_CLASS = 'text-text-muted border-border hover:text-accent hover:border-accent'

const TocList = ({
  toc,
  activeHeadingId,
  onClick,
}: {
  toc: TocItem[]
  activeHeadingId: string
  onClick?: () => void
}): JSX.Element => (
  <>
    {toc.map((item) => {
      const isTocActive = activeHeadingId === item.id
      return (
        <a
          key={item.id}
          href={`#${item.id}`}
          className={`${TOC_LINK_BASE_CLASS} ${isTocActive ? TOC_LINK_ACTIVE_CLASS : TOC_LINK_INACTIVE_CLASS}`}
          // oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- Heading level controls this item's indentation.
          style={{
            paddingLeft: `${(item.level - FIRST_HEADING_LEVEL) * TOC_PADDING_PER_LEVEL_REM + TOC_BASE_PADDING_REM}rem`,
          }}
          onClick={onClick}
        >
          {item.text}
        </a>
      )
    })}
  </>
)

/*
 * PROJ-495 (R13): the draft lives server-side now, so this can surface on any device —
 * not just after a crash on the same browser.
 */
const DraftRestoreBanner = ({
  updatedAt,
  pageChangedSince,
  onRestore,
  onDiscard,
  busy,
}: {
  updatedAt: number
  pageChangedSince?: boolean
  busy: boolean
  onRestore: () => void
  onDiscard: () => void
}): JSX.Element => {
  const bannerClass = [
    'mb-3 px-3 py-2 border border-border rounded bg-surface text-sm flex items-center',
    'justify-between gap-3 flex-wrap',
  ].join(' ')
  return (
    <div className={bannerClass}>
      <span>
        Restore unsaved draft from {formatTimestamp(updatedAt)}?
        {pageChangedSince === true && (
          <span className='block text-text-muted text-[0.8rem]'>
            The page has been saved since this draft was started — saving it will ask before overwriting.
          </span>
        )}
      </span>
      <div className='flex gap-2 shrink-0'>
        <Button variant='primary' size='sm' onClick={onRestore} disabled={busy}>
          Restore
        </Button>
        <Button variant='outline' size='sm' onClick={onDiscard} disabled={busy} aria-busy={busy}>
          Discard
        </Button>
      </div>
    </div>
  )
}

interface ArticleHeader {
  breadcrumbs: FlatEntry[]
  handleNavigate: (slug: string) => void
  showToc: boolean
  toc: TocItem[]
  activeHeadingId: string
  editing: boolean
  editTitle: string
  handleEditTitleChange: (value: string) => void
  saving: boolean
  handleSave: () => void
  handleCancelEdit: () => void
  handleStartEdit: () => void
  handleStartCreateChild: (pageId: string) => void
  handleDelete: () => void
  // PROJ-489 (R7): the metadata header card's Verify button.
  handleVerify: () => void
  verifying: boolean
  verifyError: string | undefined
  moving: boolean
  moveOptions: SelectOption[]
  moveTargetId: string
  moveSaving: boolean
  moveError: string | undefined
  handleStartMove: () => void
  handleMoveTargetChange: (value: string) => void
  handleSubmitMove: () => void
  handleCancelMove: () => void
  latestRevision: WikiRevision | undefined
  saveError: string | undefined
  // PROJ-797: set only after a 409 — rebases the user's text onto the current revision.
  handleOverwriteWithMine: (() => void) | undefined
  draftBanner: ServerDraft | undefined
  draftWarning: string | undefined
  handleRestoreDraft: () => void
  handleDiscardDraft: () => void
  workspaceSlug?: string
}

export interface WikiArticle {
  header: ArticleHeader
  // PROJ-803: report each attachment so heading observation can follow remounts.
  setContentRef: (node: HTMLDivElement | null) => void
  editContent: string
  handleEditContentChange: (value: string) => void
  // Prepared by the request-local Comark pipeline, including sanitized scoped wiki links.
  renderedHtml: string
  revisions: WikiRevision[]
  showHistory: boolean
  handleToggleHistory: () => void
  handleRestoreRevision: (revision: WikiRevision) => void
  restoringRevisionId: string | undefined
  attachments: Attachment[]
  uploadFormOpen: boolean
  uploadError: string | undefined
  handleToggleUploadForm: (open: boolean) => void
  handleCancelUpload: () => void
  handleDeleteAttachment: (attachmentId: string) => void
  handleUploadInlineImage: (file: File) => Promise<string | undefined>
}

const renderOverwriteActions = (onOverwriteWithMine: () => void): JSX.Element => (
  <div className='mt-2 flex gap-2 flex-wrap items-center'>
    <Button variant='primary' size='sm' onClick={onOverwriteWithMine}>
      Overwrite with mine
    </Button>
    <span className='text-text-muted text-[0.8rem]'>or copy your text from the editor before reloading.</span>
  </div>
)

const PageArticleMeta = ({ page, header }: { page: WikiPageData; header: ArticleHeader }): JSX.Element => {
  const isPublicViewer = usePublicViewer(header.workspaceSlug)
  const renderMobileToc = (): JSX.Element => (
    <div className='pt-2'>
      <TocList toc={header.toc} activeHeadingId={header.activeHeadingId} />
    </div>
  )

  return (
    <>
      <PageBreadcrumbs breadcrumbs={header.breadcrumbs} onNavigate={header.handleNavigate} />

      {header.showToc && (
        <details className='mb-4 max-[900px]:block min-[901px]:hidden'>
          <summary className='cursor-pointer text-[0.8rem] text-text-muted select-none'>
            Contents ({header.toc.length})
          </summary>
          {renderMobileToc()}
        </details>
      )}

      <PageHeader
        editing={header.editing}
        pageId={page.id}
        title={page.title}
        editTitle={header.editTitle}
        onEditTitleChange={header.handleEditTitleChange}
        saving={header.saving}
        onSave={header.handleSave}
        onCancelEdit={header.handleCancelEdit}
        onStartEdit={header.handleStartEdit}
        onStartCreateChild={header.handleStartCreateChild}
        onStartMove={header.handleStartMove}
        onDelete={header.handleDelete}
        isPublicViewer={isPublicViewer}
      />

      {!header.editing && (
        <WikiMetadataCard
          page={page}
          onVerify={header.handleVerify}
          verifying={header.verifying}
          verifyError={header.verifyError}
          isPublicViewer={isPublicViewer}
        />
      )}

      {header.moving && (
        <MovePageForm
          options={header.moveOptions}
          value={header.moveTargetId}
          saving={header.moveSaving}
          error={header.moveError}
          onChange={header.handleMoveTargetChange}
          onSubmit={header.handleSubmitMove}
          onCancel={header.handleCancelMove}
        />
      )}

      {header.latestRevision && (
        <p className='text-[0.8rem] text-text-muted mt-1 mb-5'>
          Last edited by <strong className='text-text-base'>{header.latestRevision.author_name ?? 'Unknown'}</strong> at{' '}
          {formatTimestamp(header.latestRevision.created_at)}
        </p>
      )}

      {isNonEmptyText(header.saveError) && (
        <div role='alert' className='text-danger-text mb-3'>
          <p className='m-0'>{header.saveError}</p>
          {header.handleOverwriteWithMine && renderOverwriteActions(header.handleOverwriteWithMine)}
        </div>
      )}

      {header.editing && isNonEmptyText(header.draftWarning) && (
        <output className='block bg-warning-bg border border-warning-border rounded px-3 py-2 text-[0.85rem] mb-3'>
          {header.draftWarning}
        </output>
      )}

      {header.editing && header.draftBanner && (
        <DraftRestoreBanner
          busy={header.saving}
          updatedAt={header.draftBanner.updatedAt}
          pageChangedSince={header.draftBanner.pageChangedSince}
          onRestore={header.handleRestoreDraft}
          onDiscard={header.handleDiscardDraft}
        />
      )}
    </>
  )
}

const PageArticle = ({ page, article }: { page: WikiPageData; article: WikiArticle }): JSX.Element => {
  const { setContentRef, renderedHtml } = article
  // PROJ-860: memoise the rendered-content vnode itself, keyed on the already-memoised
  // Keep the sanitized article element stable across unrelated sidebar and scroll updates.
  const articleContent = useMemo(
    () => (
      <div
        ref={setContentRef}
        className='markdown-content prose prose-sm max-w-none'
        // oxlint-disable-next-line react/no-danger, react-perf/jsx-no-new-object-as-prop -- The sanitized HTML is rendered within this memoized article vnode.
        dangerouslySetInnerHTML={{ __html: renderedHtml }}
      />
    ),
    [renderedHtml, setContentRef],
  )
  const renderWikiEditor = (): JSX.Element => (
    <div className='mb-3'>
      <MarkdownEditor
        value={article.editContent}
        onChange={article.handleEditContentChange}
        minHeight='320px'
        onImageFile={article.handleUploadInlineImage}
      />
    </div>
  )

  return (
    <div className='flex gap-8 items-start'>
      <article className='flex-1 min-w-0'>
        <PageArticleMeta page={page} header={article.header} />

        {article.header.editing ? renderWikiEditor() : articleContent}

        <RevisionsHistory
          revisions={article.revisions}
          showHistory={article.showHistory}
          onToggle={article.handleToggleHistory}
          workspaceSlug={article.header.workspaceSlug}
          pageSlug={page.slug}
          onRestore={article.handleRestoreRevision}
          restoringId={article.restoringRevisionId}
          editing={article.header.editing}
        />

        <AttachmentsPanel
          attachments={article.attachments}
          workspaceSlug={article.header.workspaceSlug}
          content={article.header.editing ? article.editContent : page.content}
          uploadFormOpen={article.uploadFormOpen}
          uploadError={article.uploadError}
          onToggleUploadForm={article.handleToggleUploadForm}
          onCancelUpload={article.handleCancelUpload}
          onDeleteAttachment={article.handleDeleteAttachment}
        />

        <footer className='mt-8 pt-4 border-t border-border text-xs text-text-muted'>
          Last updated: {formatTimestamp(page.updated_at)}
        </footer>
      </article>

      {article.header.showToc && (
        <nav
          className={[
            'w-[190px] shrink-0 sticky top-6 self-start max-h-[calc(100vh-3rem)]',
            'overflow-y-auto text-[0.8rem] max-[900px]:hidden',
          ].join(' ')}
          aria-label='Table of contents'
        >
          <h3 className='m-0 mb-2 text-xs uppercase tracking-[0.05em] text-text-muted font-semibold'>Contents</h3>
          <TocList toc={article.header.toc} activeHeadingId={article.header.activeHeadingId} />
        </nav>
      )}
    </div>
  )
}

export const WikiMainContent = (
  props: Readonly<{
    creation: WikiPageCreation
    slug: string
    pageData: Pick<WikiPageLoadState, 'page' | 'loading' | 'error'>
    article: WikiArticle
  }>,
): undefined | JSX.Element => {
  if (props.creation.form.creating) {
    return <CreatePageForm creation={props.creation} />
  }
  if (!props.slug) {
    return <p className='text-text-muted'>Select a page from the sidebar or create a new one.</p>
  }
  if (props.pageData.loading) {
    return <p aria-live='polite'>Loading…</p>
  }
  if (isNonEmptyText(props.pageData.error)) {
    /*
     * PROJ-487: a slug that resolves to nothing (not even via a PROJ-483 redirect)
     * gets a dedicated 404 message rather than the generic failure text.
     */
    if (props.pageData.error.includes('404')) {
      return (
        <p role='alert' className='text-text-muted'>
          No wiki page found at &quot;{props.slug}&quot;.
        </p>
      )
    }
    return (
      <p role='alert' className='text-danger-text'>
        Failed to load page: {props.pageData.error}
      </p>
    )
  }
  if (!props.pageData.page) {
    return undefined
  }
  return <PageArticle page={props.pageData.page} article={props.article} />
}

// The server route DTO owns identity. The local empty-slug transition only supports optimistic deletion before native navigation completes.
