import { Array, Effect, Option, Schema, String } from 'effect'
import { Html, HtmlServer } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { DeploymentBrand, deploymentBrand } from '#contracts/deployment-brand.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { loadBrand } from '@/brand.ts'
import { RequestServices } from '@/request.ts'

const Workspace = Schema.Struct({ name: Schema.String, slug: Schema.String })
const Guest = Schema.TaggedStruct('Guest', {})
const SignedIn = Schema.TaggedStruct('SignedIn', { label: Schema.String })
const Account = Schema.Union([Guest, SignedIn])
const isSignedIn = Schema.is(SignedIn)
const NavigationLink = Schema.Struct({ href: Schema.String, label: Schema.String, current: Schema.Boolean })
const ChromeProps = Schema.Struct({
  brand: DeploymentBrand,
  account: Account,
  returnTo: Schema.String,
  links: Schema.Array(NavigationLink),
  workspaces: Schema.Array(Workspace),
  workspace: Schema.optional(Schema.String),
})

const baseLinks = [
  { path: '/', label: 'Projects' },
  { path: '/issues', label: 'Issues' },
  { path: '/my-issues', label: 'My issues' },
  { path: '/settings/groups', label: 'Groups' },
  { path: '/settings/tokens', label: 'Connect Agent' },
]

const linksFor = (
  pathname: string,
  workspace: string | undefined,
  signedIn: boolean,
): typeof ChromeProps.Type.links => {
  const links = [...(signedIn ? baseLinks : []), { path: '/help', label: 'Help' }]
  return links.map(({ path, label }) => ({
    label,
    href: isNonEmptyText(workspace) && path !== '/help' ? `${path}?${new URLSearchParams({ workspace })}` : path,
    current: pathname === path || (path !== '/' && String.startsWith(pathname, `${path}/`)),
  }))
}

const AccountForm = Html.component({
  name: 'ProjektorSessionForm',
  props: Schema.Struct({ account: Account, returnTo: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const { account, returnTo } = html.props
    const signedIn = isSignedIn(account)
    const label = signedIn ? html.span.children(account.label) : undefined
    const action = html.input
      .attr('type', 'hidden')
      .attr('name', 'action')
      .attr('value', signedIn ? 'logout' : 'login')
    const destination = html.input.attr('type', 'hidden').attr('name', 'redirect_url').attr('value', returnTo)
    const submit = Button(html, { props: { type: 'submit' } }).children(signedIn ? 'Sign out' : 'Sign in')
    return html.form
      .attr('method', 'POST')
      .attr('action', '/auth/session')
      .class('flex items-center gap-3')
      .children(label, action, destination, submit)
  },
})

const WorkspaceForm = Html.component({
  name: 'ProjektorWorkspaceForm',
  props: Schema.Struct({ items: Schema.Array(Workspace), selected: Schema.optional(Schema.String) }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const { items, selected } = html.props
    const options = items.map(({ slug, name }) => html.option.key(slug).attr('value', slug).children(name))
    const all = html.option.attr('value', '').children('All workspaces')
    const select = html.select
      .attr('name', 'workspace')
      .value(selected ?? '')
      .children(all, options)
    const label = html.label.class('flex items-center gap-2').children('Workspace', select)
    const submit = Button(html, { props: { type: 'submit' } }).children('Open workspace')
    return html.form.attr('method', 'GET').attr('action', '/').class('flex flex-wrap gap-2').children(label, submit)
  },
})

const Chrome = Html.component({
  name: 'ProjektorChrome',
  props: ChromeProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const { account, brand, links, returnTo, workspaces, workspace } = html.props
    const app = html.a.attr('href', '/').class('font-bold').children(brand.name)
    const items = links.map(({ href, label, current }) => {
      const link = html.a.attr('href', href).children(label)
      const active = current ? link.attr('aria-current', 'page') : link
      return html.li.key(href).children(active)
    })
    const navigation = html.nav
      .attr('aria-label', 'Application')
      .children(html.ul.class('flex flex-wrap gap-4').children(items))
    const work = Array.isReadonlyArrayNonEmpty(workspaces)
      ? WorkspaceForm(html, { props: { items: workspaces, selected: workspace } })
      : undefined
    const session = AccountForm(html, { props: { account, returnTo } })
    return html.header
      .class('flex flex-wrap items-center gap-4 border-b border-border px-4 py-2')
      .children(app, navigation, work, session)
  },
})

const accessibleScope = (scope: RequestScope | undefined): RequestScope | undefined =>
  scope?.user.email === 'public-viewer@projektor.local' ? undefined : scope

const standalonePage = (pathname: string): boolean =>
  pathname === '/help' || pathname === '/share' || String.startsWith(pathname, '/share/')

export const loadChrome: Effect.Effect<string, never, RequestServices> = Effect.gen(function* () {
  const { env, request, url, scope: readScope } = yield* RequestServices
  const loaded = standalonePage(url.pathname) ? Option.none() : yield* Effect.option(readScope())
  const scope = accessibleScope(Option.getOrUndefined(loaded))
  const selection = scope?.selection
  const workspace =
    selection?.kind === 'workspace' || selection?.kind === 'project' ? selection.workspace.slug : undefined
  const brand = scope ? yield* loadBrand(env, scope, request) : deploymentBrand(env)
  const account: typeof Account.Type = scope
    ? SignedIn.make({ label: isNonEmptyText(scope.user.name) ? scope.user.name : scope.user.email })
    : Guest.make({})
  const props = {
    brand,
    account,
    returnTo: `${url.pathname}${url.search}`,
    workspace,
    workspaces: scope?.workspaces ?? [],
    links: linksFor(url.pathname, workspace, isSignedIn(account)),
  }
  const rendered = yield* HtmlServer.renderToHtml(Chrome, props)
  if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
    yield* Effect.logError('Projektor navigation failed to render.', rendered.failures)
    return ''
  }
  return rendered.html
})
