import { Array, Effect, Option, Schema, String } from 'effect'
import { Html, HtmlServer } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'
import type { ButtonElement } from 'effect/ui/kit'

import { DeploymentBrand, deploymentBrand } from '#contracts/deployment-brand.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { loadBrand } from '@/brand.ts'
import { RequestServices } from '@/request.ts'

const Workspace = Schema.Struct({ name: Schema.String, slug: Schema.String })
const Guest = Schema.Literal('Guest')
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

const disclosureStyle = 'min-h-11 cursor-pointer rounded-md px-2 py-2 font-medium focus-visible:outline-2'
const submitStyle = 'rounded-md border border-border px-3 py-2 focus-visible:outline-2'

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
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { account, returnTo } = html.props
    const signedIn = isSignedIn(account)
    const submit = (action: 'login' | 'logout', label: string): ButtonElement<never> =>
      Button(html, { props: { type: 'submit' } })
        .class(submitStyle)
        .attrs({ name: 'action', value: action })
        .children(label)
    const destination = html.input.attr('type', 'hidden').attr('name', 'redirect_url').attr('value', returnTo)
    const form = html.form
      .attr('method', 'POST')
      .attr('action', '/auth/session')
      .class('flex flex-wrap items-center gap-2')
      .children(
        destination,
        submit('login', signedIn ? 'Refresh session' : 'Sign in'),
        signedIn && submit('logout', 'Sign out'),
      )
    return signedIn
      ? html.details
          .class('min-w-0')
          .children(html.summary.class(`${disclosureStyle} wrap-anywhere`).children(`Account: ${account.label}`), form)
      : form
  },
})

const WorkspaceForm = Html.component({
  name: 'ProjektorWorkspaceForm',
  props: Schema.Struct({ items: Schema.Array(Workspace), selected: Schema.optional(Schema.String) }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { items, selected } = html.props
    const options = items.map(({ slug, name }) => html.option.key(slug).attr('value', slug).children(name))
    const all = html.option.attr('value', '').children('All workspaces')
    const select = html.select
      .class('min-w-0 max-w-full rounded-md border border-border px-2 py-2 focus-visible:outline-2')
      .attr('name', 'workspace')
      .value(selected ?? '')
      .children(all, options)
    const label = html.label.class('flex min-w-0 max-w-full items-center gap-2').children('Workspace', select)
    const submit = Button(html, { props: { type: 'submit' } })
      .class(submitStyle)
      .children('Open workspace')
    return html.form
      .attr('method', 'GET')
      .attr('action', '/')
      .class('flex min-w-0 max-w-full basis-full flex-wrap items-center gap-2 md:basis-auto')
      .children(label, submit)
  },
})

const Chrome = Html.component({
  name: 'ProjektorChrome',
  props: ChromeProps,
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { account, brand, links, returnTo, workspaces, workspace } = html.props
    const skip = html.a.class('skip-link').attr('href', '#projektor-app').children('Skip to content')
    const app = html.a.attr('href', '/').class('min-w-0 self-start py-2 font-bold wrap-anywhere').children(brand.name)
    const items = links.map(({ href, label, current }) => {
      const link = html.a
        .class(
          'block rounded-md px-2 py-2 hover:underline focus-visible:outline-2 aria-[current=page]:font-semibold aria-[current=page]:underline',
        )
        .attrs({ href, 'aria-current': current ? 'page' : undefined })
        .children(label)
      return html.li.key(href).children(link)
    })
    const desktop = html.ul.class('hidden flex-wrap gap-1 md:flex').children(items)
    const mobile = html.details
      .class('md:hidden')
      .children(html.summary.class(disclosureStyle).children('Menu'), html.ul.class('grid gap-1').children(items))
    const navigation = html.nav.attr('aria-label', 'Application').class('min-w-0').children(desktop, mobile)
    const work = Array.isReadonlyArrayNonEmpty(workspaces)
      ? WorkspaceForm(html, { props: { items: workspaces, selected: workspace } })
      : undefined
    const session = AccountForm(html, { props: { account, returnTo } })
    return html.header
      .class('flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-2')
      .children(skip, app, navigation, work, session)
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
    : 'Guest'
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
