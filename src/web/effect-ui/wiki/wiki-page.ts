import { Predicate, Schema, String } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes native HTML and metadata at this entry point.
import { Html, HtmlHead } from 'effect/ui/html'

import { Page, Tree, WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'

import { WikiAttachments } from './wiki-attachments.ts'
import { WikiHistory, WikiToc, wikiMarkdown } from './wiki-history.ts'
import { wikiNavigation } from './wiki-navigation.ts'
import { wikiHref, wikiManagementPath, wikiPagePath } from './wiki-paths.ts'

const Props = Schema.Struct({ seed: WikiSeedDataSchema })
type Seed = typeof WikiSeedDataSchema.Type
const managementFlags = { canWrite: Schema.Boolean, canTrash: Schema.Boolean }

const createSlug = (title: string): string =>
  title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')

const Editor = Html.component({
  name: 'WikiEditor',
  props: Props,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  view: (html) => {
    const { seed } = html.props
    const { page, draft } = seed
    const create = seed.mode === 'create'
    const path = create ? '/wiki/new' : `${wikiPagePath(seed.slug)}/edit`
    const action = wikiHref(seed, path)
    const title = draft?.title ?? page?.title ?? seed.createTitle
    const body = draft?.content ?? page?.content ?? ''
    const baseRevisionId = draft ? draft.baseRevisionId : page?.revisionId
    return html.form
      .attr('method', 'post')
      .attr('action', action)
      .children(
        html.label.attr('for', 'wiki-title').children('Title (required)'),
        html.input.attr('id', 'wiki-title').attr('name', 'title').attr('value', title).attr('required', ''),
        create ? html.label.attr('for', 'wiki-slug').children('Slug (required)') : undefined,
        create
          ? html.input
              .attr('id', 'wiki-slug')
              .attr('name', 'slug')
              .attr('value', createSlug(seed.createTitle))
              .attr('required', '')
              .attr('pattern', globalThis.String.raw`[a-z0-9\-]+`)
          : undefined,
        html.label.attr('for', 'wiki-content').children('Content (Markdown)'),
        html.textarea.attr('id', 'wiki-content').attr('name', 'content').attr('rows', '24').value(body),
        html.input
          .attr('type', 'hidden')
          .attr('name', 'baseRevisionId')
          .attr('value', baseRevisionId ?? ''),
        html.input
          .attr('type', 'hidden')
          .attr('name', 'expectedDraftRevision')
          .attr('value', seed.draftRevision ?? ''),
        html.button
          .attr('type', 'submit')
          .attr('name', 'intent')
          .attr('value', 'publish')
          .children(create ? 'Create page' : 'Publish changes'),
        create
          ? undefined
          : html.button
              .attr('type', 'submit')
              .attr('name', 'intent')
              .attr('value', 'save-draft')
              .children('Save private draft'),
        create || !draft
          ? undefined
          : html.button
              .attr('type', 'submit')
              .attr('name', 'intent')
              .attr('value', 'discard-draft')
              .attr('formnovalidate', '')
              .children('Discard private draft'),
      )
  },
})

const heading = (seed: Seed): string => {
  if (seed.mode === 'create') {
    return 'Create wiki page'
  }
  if (seed.mode === 'edit') {
    return `Edit ${seed.page?.title ?? 'page'}`
  }
  return seed.page?.title ?? 'Wiki'
}

export const WikiRecovery = Html.component({
  name: 'WikiRecovery',
  props: Schema.Struct({
    message: Schema.String,
    title: Schema.String,
    content: Schema.String,
    returnTo: Schema.String,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  head: () => [Head.title('Wiki changes not saved · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const { message, title, content, returnTo } = html.props
    return html.main.children(
      html.h1.children('Wiki changes were not saved'),
      html.p.attr('role', 'alert').children(message),
      html.p.children('Copy your changes before returning to the wiki.'),
      html.label.attr('for', 'recovery-title').children('Title'),
      html.input.attr('id', 'recovery-title').attr('readonly', '').value(title),
      html.label.attr('for', 'recovery-content').children('Content'),
      html.textarea.attr('id', 'recovery-content').attr('rows', '24').attr('readonly', '').value(content),
      html.a.attr('href', returnTo).children('Return to wiki'),
    )
  },
})

const wikiTrashResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('trashed'), title: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('conflict'), message: Schema.String }),
])
export type WikiTrashResult = typeof wikiTrashResult.Type
const trashHeading = (result: WikiTrashResult): string =>
  result.kind === 'trashed' ? 'Page moved to trash' : 'Page could not be restored'

export const WikiTrashReceipt = Html.component({
  name: 'WikiTrashReceipt',
  props: Schema.Struct({ result: wikiTrashResult, undo: Schema.String, back: Schema.String }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  head: ({ props: { result } }) => [Head.title(`${trashHeading(result)} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { result, undo, back } = html.props
    return html.main
      .attr('id', 'main-content')
      .class('grid justify-items-start gap-3 p-4')
      .children(
        html.h1.children(trashHeading(result)),
        result.kind === 'trashed'
          ? html.p.children(`“${result.title}” and its child pages were moved to trash.`)
          : html.p.attr('role', 'alert').children(result.message),
        html.form
          .attr('method', 'post')
          .attr('action', undo)
          .attr('aria-label', 'Undo move to trash')
          .children(html.button.class('btn btn-outline').attr('type', 'submit').children('Undo move to trash')),
        html.a.attr('href', back).children('Return to wiki'),
      )
  },
})

const MoveProps = Schema.Struct({
  page: Page,
  workspaceSlug: Schema.String,
  projectId: Schema.String,
  tree: Tree,
})

const moveParents = (tree: Seed['tree'], pageId: string): Seed['tree'] =>
  tree.flatMap((node) => (node.id === pageId ? [] : [node, ...moveParents(node.children, pageId)]))

const MoveForm = Html.component({
  name: 'WikiMoveForm',
  props: MoveProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  view: (html) => {
    const { page, tree, ...scope } = html.props
    const options = moveParents(tree, page.id).map((parent) => {
      const option = html.option.key(parent.id).attr('value', parent.id)
      return (parent.id === page.parent_id ? option.attr('selected', '') : option).children(parent.title)
    })
    const select = html.select
      .attr('id', 'wiki-parent')
      .attr('name', 'parentId')
      .attr('aria-describedby', 'wiki-parent-description')
      .children(html.option.attr('value', '').children('No parent (root)'), options)
    const hint = Predicate.isNotNullish(page.project_id)
      ? 'Choose a page in the same project.'
      : 'Choose a workspace-level page.'
    const action = wikiHref(scope, wikiManagementPath(page.id, 'move'))
    const form = html.form
      .attr('method', 'post')
      .attr('action', action)
      .attr('aria-label', 'Move page')
      .children(
        html.label.attr('for', 'wiki-parent').children('New parent page'),
        html.p.attr('id', 'wiki-parent-description').children(hint),
        select,
        html.button.class('btn btn-outline').attr('type', 'submit').children('Move page'),
      )
    return html.details.children(html.summary.class('cursor-pointer').children('Move page…'), form)
  },
})

const WikiManagement = Html.component({
  name: 'WikiManagement',
  props: Schema.Struct({ ...MoveProps.fields, ...managementFlags }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  view: (html) => {
    const { page, canWrite, canTrash, ...scope } = html.props
    const trashPath = wikiHref(scope, wikiManagementPath(page.id, 'trash'))
    const verify =
      canWrite && page.freshness
        ? html.form
            .attr('method', 'post')
            .attr('action', wikiHref(scope, wikiManagementPath(page.id, 'verify')))
            .attr('aria-label', 'Verify page')
            .children(html.button.class('btn btn-outline').attr('type', 'submit').children('Verify page'))
        : undefined
    const trash = canTrash
      ? html.details.children(
          html.summary.class('cursor-pointer').children('Move to trash…'),
          html.p
            .attr('id', 'wiki-trash-description')
            .children('This moves the page and its child pages to trash. You can undo the move on the next screen.'),
          html.form
            .attr('method', 'post')
            .attr('action', trashPath)
            .attr('aria-label', 'Move page to trash')
            .children(
              html.button
                .class('btn btn-danger')
                .attr('type', 'submit')
                .attr('aria-describedby', 'wiki-trash-description')
                .children('Move page to trash'),
            ),
        )
      : undefined
    return html.div
      .class('flex flex-wrap items-start gap-3')
      .children(
        page.freshness ? html.p.children(`Verification: ${String.capitalize(page.freshness.state)}`) : undefined,
        verify,
        canWrite ? MoveForm(html, { props: { ...scope, page } }) : undefined,
        trash,
      )
  },
})

export const WikiPage = Html.component({
  name: 'ProjektorWiki',
  props: Schema.Struct({ ...Props.fields, toc: WikiToc, ...managementFlags, canAttach: Schema.Boolean }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: (page) => page.model,
  head: ({ props: { seed } }) => [Head.title(`${seed.page?.title ?? 'Wiki'} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { seed, toc, canWrite, canTrash, canAttach } = html.props
    const { page } = seed
    const editing = seed.mode !== 'read'
    const readingPage = editing ? undefined : page
    const canEdit = editing && !seed.publicViewer && (seed.mode !== 'edit' || seed.draftStatus === 'ready')
    const editPath = page ? wikiHref(seed, `${wikiPagePath(page.slug)}/edit`) : ''
    const warning = seed.mode === 'edit' && seed.draftStatus === 'failed'
    const content = html.main.attr('id', 'main-content').children(
      html.h1.children(heading(seed)),
      readingPage && !seed.publicViewer ? html.a.attr('href', editPath).children('Edit page') : undefined,
      canEdit ? Editor(html, { props: { seed } }) : undefined,
      readingPage && (readingPage.freshness || canWrite || canTrash)
        ? WikiManagement(html, {
            props: {
              page: readingPage,
              workspaceSlug: seed.workspaceSlug,
              projectId: seed.projectId,
              tree: seed.tree,
              canWrite,
              canTrash,
            },
          })
        : undefined,
      readingPage ? wikiMarkdown(html, toc) : undefined,
      readingPage ? WikiHistory(html, { props: { seed } }) : undefined,
      readingPage
        ? WikiAttachments(html, {
            props: {
              page: readingPage,
              attachments: seed.attachments,
              workspaceSlug: seed.workspaceSlug,
              canWrite: canAttach,
            },
          })
        : undefined,
      warning
        ? html.p.attr('role', 'alert').children('Your draft could not be loaded. Reload this page before publishing.')
        : undefined,
      !page && !editing ? html.p.children('Select a page from the wiki navigation.') : undefined,
    )
    return html.div.children(
      html.a.attr('href', '#main-content').children('Skip to content'),
      wikiNavigation(html, seed),
      content,
    )
  },
})
