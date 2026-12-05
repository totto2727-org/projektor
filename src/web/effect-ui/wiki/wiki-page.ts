import { Array, Schema } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Effect publishes its native HTML and Markdown APIs at this entry point.
import { Html, HtmlHead, Markdown, MarkdownParser } from 'effect/ui/html'

import { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'

import { WikiHistory } from './wiki-history.ts'
import { wikiHref } from './wiki-paths.ts'

const Props = Schema.Struct({ seed: WikiSeedDataSchema })
type Seed = typeof WikiSeedDataSchema.Type

const pagePath = (slug: string): string => `/wiki/${encodeURIComponent(slug)}`
type HtmlBuilder = Parameters<typeof Markdown.view<never>> extends [infer First, ...unknown[]] ? First : never

const treeList = (
  html: HtmlBuilder,
  seed: Seed,
  nodes: Seed['tree'],
): Html.Element<never, never, Html.EventsOf<'ul'>, HTMLUListElement, 'ul'> =>
  html.ul.children(
    nodes.map((node) => {
      const link = wikiHref(seed, pagePath(node.slug))
      const anchor = html.a
        .attr('href', link)
        .attr('aria-current', seed.slug === node.slug ? 'page' : undefined)
        .children(node.title)
      return html.li
        .key(node.id)
        .children(anchor, Array.isArrayNonEmpty(node.children) ? treeList(html, seed, node.children) : undefined)
    }),
  )

const Navigation = Html.component({
  name: 'WikiNavigation',
  props: Props,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: (page) => page.model,
  view: (html) => {
    const { seed } = html.props
    const results = seed.searchResults.map((node) => {
      const link = wikiHref(seed, pagePath(node.slug))
      return html.li.key(node.id).children(html.a.attr('href', link).children(node.title))
    })
    const create = wikiHref(seed, '/wiki/new')
    const search = html.form
      .attr('action', '/wiki')
      .attr('method', 'get')
      .children(
        html.label.attr('for', 'wiki-search').children('Search wiki pages'),
        html.input.attr('id', 'wiki-search').attr('type', 'search').attr('name', 'q').value(seed.searchQuery),
        html.input.attr('type', 'hidden').attr('name', 'workspace').attr('value', seed.workspaceSlug),
        seed.projectId
          ? html.input.attr('type', 'hidden').attr('name', 'projectId').attr('value', seed.projectId)
          : html.input.attr('type', 'hidden').attr('name', 'scope').attr('value', 'workspace'),
        html.button.attr('type', 'submit').children('Search'),
      )
    return html.nav
      .attr('aria-label', 'Wiki pages')
      .children(
        html.h2.children('Pages'),
        search,
        seed.searchQuery ? html.ul.children(results) : treeList(html, seed, seed.tree),
        seed.publicViewer ? undefined : html.a.attr('href', create).children('Create page'),
      )
  },
})

const Editor = Html.component({
  name: 'WikiEditor',
  props: Props,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: (page) => page.model,
  view: (html) => {
    const { seed } = html.props
    const { page } = seed
    const create = seed.mode === 'create'
    const path = create ? '/wiki/new' : `${pagePath(seed.slug)}/edit`
    const action = wikiHref(seed, path)
    const title = seed.draft?.title ?? page?.title ?? seed.createTitle
    const body = seed.draft?.content ?? page?.content ?? ''
    return html.form
      .attr('method', 'post')
      .attr('action', action)
      .children(
        html.label.attr('for', 'wiki-title').children('Title (required)'),
        html.input.attr('id', 'wiki-title').attr('name', 'title').attr('value', title).attr('required', ''),
        create ? html.label.attr('for', 'wiki-slug').children('Slug (required)') : undefined,
        create
          ? html.input.attr('id', 'wiki-slug').attr('name', 'slug').attr('required', '').attr('pattern', '[a-z0-9-]+')
          : undefined,
        html.label.attr('for', 'wiki-content').children('Content (Markdown)'),
        html.textarea.attr('id', 'wiki-content').attr('name', 'content').attr('rows', '24').value(body),
        html.input
          .attr('type', 'hidden')
          .attr('name', 'baseRevisionId')
          .attr('value', page?.revisionId ?? ''),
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
        create || !seed.draft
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
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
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

export const WikiPage = Html.component({
  name: 'ProjektorWiki',
  props: Props,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: (page) => page.model,
  head: ({ props: { seed } }) => [Head.title(`${seed.page?.title ?? 'Wiki'} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { seed } = html.props
    const { page } = seed
    const editing = seed.mode !== 'read'
    const canEdit = editing && !seed.publicViewer && (seed.mode !== 'edit' || seed.draftStatus === 'ready')
    const editPath = page ? wikiHref(seed, `${pagePath(page.slug)}/edit`) : ''
    const body =
      page && !editing ? Markdown.view(html, MarkdownParser.parseMarkdownLenient(page.content).document) : undefined
    const warning = editing && seed.mode === 'edit' && seed.draftStatus === 'failed'
    const content = html.main
      .attr('id', 'main-content')
      .children(
        html.h1.children(heading(seed)),
        page && !editing && !seed.publicViewer ? html.a.attr('href', editPath).children('Edit page') : undefined,
        canEdit ? Editor(html, { props: { seed } }) : undefined,
        body,
        page && !editing ? WikiHistory(html, { props: { seed } }) : undefined,
        warning
          ? html.p.attr('role', 'alert').children('Your draft could not be loaded. Reload this page before publishing.')
          : undefined,
        !page && !editing ? html.p.children('Select a page from the wiki navigation.') : undefined,
      )
    return html.div.children(
      html.a.attr('href', '#main-content').children('Skip to content'),
      Navigation(html, { props: { seed } }),
      content,
    )
  },
})
