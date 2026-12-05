import { Array, String } from 'effect'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { WIKI_WELL_KNOWN_TYPES } from '#contracts/inputs/wiki.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { ListItem, WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'

import { wikiHref } from './wiki-paths.ts'

// oxlint-disable-next-line eslint/id-length -- H is the upstream type of the native HTML builder.
type HtmlBuilder = Html.H<never>
type Node = View.Content<never>
type Seed = typeof WikiSeedDataSchema.Type
type WikiRow = typeof ListItem.Type
interface Option {
  label: string
  value: string
}

const wikiHome = '/wiki'
const pagesPanelId = 'wiki-pages-panel'
const maxSearchLength = 2000
const maxTagsTextLength = 2549
const field = 'w-full rounded-md border border-border bg-surface px-3 py-2'
const statuses = ['draft', 'current', 'stale', 'deprecated']
const statusOptions = statuses.map((status) => ({ label: String.capitalize(status), value: status }))
const typeOptions = WIKI_WELL_KNOWN_TYPES.map((type) => ({
  label: type === 'adr' ? 'ADR' : String.capitalize(type),
  value: type,
}))

export const wikiPagePath = (slug: string): string => `${wikiHome}/${encodeURIComponent(slug)}`

const filterQuery = (seed: Seed): URLSearchParams | undefined => {
  const filters = {
    q: seed.searchQuery.trim(),
    type: seed.filterType,
    status: seed.filterStatus,
    tags: seed.filterTags,
  }
  const active = Object.entries(filters).filter(([, value]) => isNonEmptyText(value))
  return Array.isArrayNonEmpty(active) ? new URLSearchParams(active) : undefined
}

const treeTypes = (nodes: Seed['tree']): string[] =>
  nodes.flatMap(({ type, children }) => [...(isNonEmptyText(type) ? [type] : []), ...treeTypes(children)])

const availableTypes = (seed: Seed): Option[] => {
  const discovered = new Set([...treeTypes(seed.tree), seed.filterType])
  const extra = [...discovered].filter(
    (type) => isNonEmptyText(type) && !typeOptions.some(({ value }) => type === value),
  )
  const labels = new Set(typeOptions.map(({ label }) => label))
  const custom = extra
    .toSorted((left, right) => left.localeCompare(right))
    .map((value) => ({
      // Core matches type strings exactly, even when the friendly labels would be identical.
      value,
      label: labels.has(value) ? `${value} (custom type)` : value,
    }))
  return [...typeOptions, ...custom]
}

const scopeFields = (html: HtmlBuilder, seed: Seed): Node[] => {
  const workspace = html.input.attr('type', 'hidden').attr('name', 'workspace').value(seed.workspaceSlug)
  const selection = seed.projectId
    ? html.input.attr('type', 'hidden').attr('name', 'projectId').value(seed.projectId)
    : html.input.attr('type', 'hidden').attr('name', 'scope').value('workspace')
  return [workspace, selection]
}

interface SelectField {
  name: string
  label: string
  defaultLabel: string
  selected: string
  options: Option[]
}
const selectField = (html: HtmlBuilder, props: SelectField): Node => {
  const { name, label, defaultLabel, selected, options } = props
  const entries = [{ label: defaultLabel, value: '' }, ...options].map((entry) =>
    html.option
      .key(entry.value)
      .attr('value', entry.value)
      .selected(entry.value === selected)
      .children(entry.label),
  )
  const select = html.select.class(field).attr('name', name).children(entries)
  return html.label.class('grid gap-1').children(label, select)
}

const filterForm = (html: HtmlBuilder, seed: Seed, path: string): Node => {
  const search = html.input
    .attr('id', 'wiki-search')
    .attr('type', 'search')
    .attr('name', 'q')
    .attr('maxlength', globalThis.String(maxSearchLength))
    .value(seed.searchQuery)
    .class(field)
  const type = selectField(html, {
    name: 'type',
    label: 'Page type',
    defaultLabel: 'All types',
    selected: seed.filterType,
    options: availableTypes(seed),
  })
  const status = selectField(html, {
    name: 'status',
    label: 'Page status',
    defaultLabel: 'All statuses',
    selected: seed.filterStatus,
    options: statusOptions,
  })
  const tags = html.input
    .attr('type', 'text')
    .attr('name', 'tags')
    .attr('maxlength', globalThis.String(maxTagsTextLength))
    .attr('aria-describedby', 'wiki-tags-help')
    .value(seed.filterTags)
    .class(field)
  const tagsField = html.label.class('grid gap-1').children('Tags', tags)
  const help = html.p
    .attr('id', 'wiki-tags-help')
    .class('text-sm text-text-muted')
    .children('Separate tags with commas. Pages can match any of them.')
  const filters = html.fieldset
    .class('grid gap-2')
    .children(html.legend.children('Filters'), type, status, tagsField, help)
  const button = html.button.class('rounded-md border border-border px-3 py-2').attr('type', 'submit')
  return html.form
    .class('grid gap-2')
    .attr('action', path)
    .attr('method', 'get')
    .children(
      scopeFields(html, seed),
      html.label.attr('for', 'wiki-search').children('Search wiki pages'),
      search,
      filters,
      button.children('Search / apply filters'),
    )
}

const pageLinks =
  (html: HtmlBuilder, seed: Seed, query?: URLSearchParams) =>
  (row: Pick<WikiRow, 'slug' | 'title'>): Node => {
    const path = wikiPagePath(row.slug)
    const target = query ? `${path}?${query}` : path
    return html.a
      .attr('href', wikiHref(seed, target))
      .attr('aria-current', (seed.page?.slug ?? seed.slug) === row.slug ? 'page' : undefined)
      .children(row.title)
  }

const treeList = (html: HtmlBuilder, seed: Seed, nodes: Seed['tree']): Node => {
  const linkTo = pageLinks(html, seed)
  const items = nodes.map((node) => {
    const nested = Array.isArrayNonEmpty(node.children) ? treeList(html, seed, node.children) : undefined
    return html.li.key(node.id).children(linkTo(node), nested)
  })
  return html.ul.class('space-y-1 border-s border-border ps-3').children(items)
}

const resultList = (html: HtmlBuilder, seed: Seed, query: URLSearchParams): Node => {
  const rows = query.has('q') ? seed.searchResults : seed.filteredPages
  if (Array.isArrayEmpty(rows)) {
    return html.p.children('No matching pages')
  }
  const linkTo = pageLinks(html, seed, query)
  const items = rows.map((row) => {
    const meta = [row.type, row.status, ...row.tags].filter((value) => isNonEmptyText(value)).join(' · ')
    const details = meta ? html.p.class('text-sm text-text-muted').children(meta) : undefined
    return html.li.key(row.id).children(linkTo(row), details)
  })
  return html.ul.class('grid gap-2').children(items)
}

const navigationContents = (html: HtmlBuilder, seed: Seed): Node => {
  const query = filterQuery(seed)
  const path = seed.mode === 'read' && seed.page ? wikiPagePath(seed.page.slug) : wikiHome
  const list = query ? resultList(html, seed, query) : treeList(html, seed, seed.tree)
  const clear = query ? html.a.attr('href', wikiHref(seed, path)).children('Clear search and filters') : undefined
  const create = seed.publicViewer
    ? undefined
    : html.a.attr('href', wikiHref(seed, '/wiki/new')).children('Create page')
  return html.nav
    .class(
      'grid min-w-0 content-start gap-3 p-4 wrap-anywhere max-md:group-open:w-[min(22rem,calc(100%_-_3rem))] max-md:group-open:overflow-y-auto max-md:group-open:overscroll-contain max-md:group-open:border-e max-md:group-open:border-border max-md:group-open:bg-background',
    )
    .attr('aria-label', 'Wiki pages')
    .children(html.h2.class('font-semibold').children('Pages'), filterForm(html, seed, path), list, clear, create)
}

export const wikiNavigation = (html: HtmlBuilder, seed: Seed): Node => {
  const trigger = html.button
    .class(
      'hidden min-h-11 cursor-pointer rounded-md border border-border bg-background px-3 py-2 font-medium focus-visible:outline-2 max-md:supports-[selector(:popover-open)]:inline-flex',
    )
    .attrs({ type: 'button', popovertarget: pagesPanelId })
    .children('Pages')
  // A native hide button restores focus to Pages, unlike a light-dismiss tap on noninteractive content.
  const dismiss = html.button
    .class(
      'hidden flex-1 cursor-pointer bg-black/35 p-2 text-white focus-visible:outline-2 focus-visible:-outline-offset-4 max-md:group-open:flex max-md:group-open:justify-end',
    )
    .attrs({
      type: 'button',
      popovertarget: pagesPanelId,
      popovertargetaction: 'hide',
      'aria-label': 'Close Wiki pages',
    })
    .children(
      html.span
        .class('grid size-8 place-items-center rounded-md bg-black/65 text-xl')
        .attr('aria-hidden', 'true')
        .children('×'),
    )
  const panel = html.div
    .attrs({ id: pagesPanelId, popover: 'auto' })
    .class(
      'group relative m-0 h-auto w-full border-0 bg-transparent p-0 text-inherit md:block max-md:open:fixed max-md:open:inset-x-0 max-md:open:top-1/2 max-md:open:bottom-0 max-md:open:flex max-md:open:overflow-hidden max-md:open:[position-anchor:auto] max-md:open:supports-[top:anchor(bottom)]:top-[min(anchor(bottom,50dvh),75dvh)]',
    )
    .children(navigationContents(html, seed), dismiss)
  return html.div.class('min-w-0').children(html.div.class('mx-4 mt-2 md:hidden').children(trigger), panel)
}
