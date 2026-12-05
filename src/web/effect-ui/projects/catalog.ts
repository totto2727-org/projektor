import { Array, Schema } from 'effect'
import { Head, UiSchema } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button, Input } from 'effect/ui/kit'

import { DeploymentBrand } from '#contracts/deployment-brand.ts'
import { hasMultipleItems } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { MAX_PROJECT_DESCRIPTION_LENGTH, MAX_PROJECT_NAME_LENGTH } from '#contracts/project-limits.ts'
import { WorkspaceMembershipSchema } from '#core/web/scope.ts'

import { PROJECT_FORM_PATH } from './paths.ts'

const ProjectCardProps = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  key: Schema.String,
  href: Schema.String,
  workspaceName: Schema.String,
  description: Schema.optional(Schema.String),
  archived: Schema.Boolean,
  openIssues: Schema.Number,
})

const CreateProjectProps = Schema.Struct({ workspaces: Schema.Array(WorkspaceMembershipSchema) })

const CreateProjectForm = Html.component({
  name: 'ProjektorCreateProject',
  props: CreateProjectProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const options = html.props.workspaces.map(({ slug, name }) =>
      html.option.key(slug).attr('value', slug).children(name),
    )
    const prompt = hasMultipleItems(html.props.workspaces)
      ? html.option.attr('value', '').children('Select a workspace')
      : undefined
    const workspace = html.select.attr('name', 'workspaceSlug').attr('required', '').children(prompt, options)
    const name = html.input.attr('name', 'name').attr('required', '').attr('maxlength', String(MAX_PROJECT_NAME_LENGTH))
    const key = html.input.attr('name', 'key').attr('required', '').attr('pattern', '[A-Z][A-Z0-9]{0,9}')
    const description = html.textarea
      .attr('name', 'description')
      .attr('maxlength', String(MAX_PROJECT_DESCRIPTION_LENGTH))
    const submit = Button(html, { props: { type: 'submit' } }).children('Create project')
    const form = html.form
      .attr('method', 'post')
      .attr('action', PROJECT_FORM_PATH)
      .class('grid gap-3')
      .children(
        html.label.class('grid gap-1').children('Workspace', workspace),
        html.label.class('grid gap-1').children('Name', name),
        html.label.class('grid gap-1').children('Key (up to 10 uppercase letters or digits)', key),
        html.label.class('grid gap-1').children('Description', description),
        submit,
      )
    return html.details.class('mb-6').children(html.summary.children('New project'), form)
  },
})

const ProjectCard = Html.component({
  name: 'ProjektorCatalogCard',
  props: ProjectCardProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { name, key, description, archived, href, workspaceName, openIssues } = html.props
    const title = html.a.attr('href', href).class('font-semibold').children(name)
    const status = archived ? `Archived · ${openIssues} open issues` : `${openIssues} open issues`
    const summary = html.p.class('text-sm text-text-muted').children(`${workspaceName} · ${key} · ${status}`)
    const descriptionNode = isNonEmptyText(description) ? html.p.children(description) : undefined
    return html.li.class('rounded-md border border-border p-4').children(title, summary, descriptionNode)
  },
})

const CatalogMessage = UiSchema.TaggedEnum({ Filtered: { value: Schema.String } })

export const ProjectCatalogProps = Schema.Struct({
  brand: DeploymentBrand,
  projects: Schema.Array(ProjectCardProps),
  writable: Schema.Array(WorkspaceMembershipSchema),
  archivedHref: Schema.String,
  includeArchived: Schema.Boolean,
})

export const ProjectCatalog = Html.component({
  name: 'ProjektorCatalog',
  props: ProjectCatalogProps,
  model: Schema.Struct({ query: Schema.String }),
  message: CatalogMessage,
}).make({
  init: () => ({ query: '' }),
  update: { Filtered: (scope, { value }) => scope.evolve({ query: value }) },
  head: ({ props: { brand } }) => [
    Head.title(`Projects · ${brand.name}`),
    HtmlHead.lang('en'),
    HtmlHead.bodyData('data-projektor-page', 'projects'),
  ],
  view: (html, { query }) => {
    const { brand, projects, writable, archivedHref, includeArchived } = html.props
    const home = html.a.attr('href', '/').children(brand.name)
    const myIssues = html.a.attr('href', '/my-issues').children('My issues')
    const help = html.a.attr('href', '/help').children('Help')
    const navigation = html.nav.attr('aria-label', 'Main').class('flex gap-4').children(home, myIssues, help)
    const title = html.h1.class('text-2xl font-bold').children('Projects')
    const create = Array.isReadonlyArrayNonEmpty(writable)
      ? CreateProjectForm(html, { props: { workspaces: writable } })
      : undefined
    const archived = html.a.attr('href', archivedHref).children(includeArchived ? 'Hide archived' : 'Show archived')
    const search = Input(html, {
      props: { value: query },
      onUpdate: CatalogMessage.Filtered,
    })
      .attr('type', 'search')
      .class('rounded-md border border-border p-2')
    const searchLabel = html.label.class('grid gap-1').children('Filter projects', search)
    const filter = query.trim().toLowerCase()
    const visible = projects.filter(({ name, key, workspaceName }) =>
      `${name} ${key} ${workspaceName}`.toLowerCase().includes(filter),
    )
    const cards = visible.map((props) => ProjectCard(html, { key: props.id, props }))
    const results = html.ul.class('grid gap-3').children(cards)
    const count = html.p.attr('aria-live', 'polite').children(`${visible.length} projects`)
    return html.main
      .class('page-container grid gap-4')
      .children(navigation, title, create, archived, searchLabel, count, results)
  },
})
