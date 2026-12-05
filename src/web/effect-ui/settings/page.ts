import { Array, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { ConnectorsSchema, TokenSchema, TokensSchema } from '#contracts/web-schemas/settings.ts'
import { formatTokenScopes } from '@/features/settings/token-scope-label.ts'
import { formatTimestampDate } from '@/features/timestamp.ts'

import { ConnectedApps } from './connectors.ts'
import { CREATE_TOKEN_PATH, REVOKE_TOKEN_PATH, settingsUrl, workspaceUrl } from './contract.ts'

const controls = 'rounded-md border border-border bg-surface px-3 py-2'
const submit = 'rounded-md border border-border px-3 py-2 font-medium hover:bg-surface'
const Model = Schema.Struct({})
const Workspace = Schema.Struct({ name: Schema.String, slug: Schema.String })
const SelectedProps = Schema.Struct({
  connectorsDenied: Schema.Boolean,
  grants: ConnectorsSchema,
  mcpUrl: Schema.optionalKey(Schema.String),
  workspace: Workspace,
  tokens: TokensSchema,
  tokensDenied: Schema.Boolean,
})
const SelectionProps = Schema.Struct({ path: Schema.String, title: Schema.String, workspaces: Schema.Array(Workspace) })
const MessageProps = Schema.Struct({ back: Schema.String, message: Schema.String, title: Schema.String })
const RevealProps = Schema.Struct({ workspaceSlug: Schema.String, secret: Schema.String })

const createHeading = 'create-token'
const pageLayout = 'page-container max-w-3xl space-y-6'
const title = 'API tokens'
const date = (timestamp: number | null, fallback: string): string =>
  Predicate.isNullish(timestamp) ? fallback : formatTimestampDate(timestamp)

const TokenCreateForm = Html.component({
  name: 'ProjektorCreateTokenForm',
  props: Schema.Struct({ workspaceSlug: Schema.String }),
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const name = html.input
      .class(controls)
      .attr('id', 'token-name')
      .attr('name', 'name')
      .attr('required', '')
      .attr('maxlength', '100')
    const expiry = html.input
      .class(controls)
      .attr('id', 'token-expiry')
      .attr('name', 'expiry')
      .attr('type', 'number')
      .attr('min', '1')
      .attr('max', '365')
      .attr('step', '1')
      .attr('aria-describedby', 'expiry-help')
    const readOnly = html.input
      .attr('id', 'token-read')
      .attr('type', 'radio')
      .attr('name', 'scope')
      .attr('value', 'read')
      .attr('checked', '')
    const readWrite = html.input
      .attr('id', 'token-write')
      .attr('type', 'radio')
      .attr('name', 'scope')
      .attr('value', 'readwrite')
    const workspace = html.input
      .attr('type', 'hidden')
      .attr('name', 'workspaceSlug')
      .attr('value', html.props.workspaceSlug)
    const create = Button(html, { props: { type: 'submit' } })
      .class(submit)
      .children('Create token')
    const nameLabel = html.label.attr('for', 'token-name').children('Name (required)')
    const nameField = html.div.class('grid gap-1').children(nameLabel, name)
    const readLabel = html.label.attr('for', 'token-read').children('Read only')
    const writeLabel = html.label.attr('for', 'token-write').children('Read and write')
    const readOption = html.div.class('flex items-center gap-2').children(readOnly, readLabel)
    const writeOption = html.div.class('flex items-center gap-2').children(readWrite, writeLabel)
    const legend = html.legend.children('Permissions')
    const permissions = html.fieldset.class('grid gap-1').children(legend, readOption, writeOption)
    const expiryLabel = html.label.attr('for', 'token-expiry').children('Expires in (days)')
    const expiryHelp = html.p
      .attr('id', 'expiry-help')
      .children('Enter a whole number from 1 to 365, or leave blank for no expiry.')
    const expiryField = html.div.class('grid gap-1').children(expiryLabel, expiry, expiryHelp)
    const heading = html.h3.attr('id', createHeading).class('text-lg font-semibold').children('Create an API token')
    const form = html.form
      .class('space-y-4')
      .attr('method', 'post')
      .attr('action', CREATE_TOKEN_PATH)
      .attr('aria-labelledby', createHeading)
      .children(workspace, nameField, permissions, expiryField, create)
    return html.section.class('space-y-3').children(heading, form)
  },
})

const TokenRow = Html.component({
  name: 'ProjektorTokenRow',
  props: Schema.Struct({ token: TokenSchema, workspaceSlug: Schema.String }),
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const { token, workspaceSlug } = html.props
    const id = html.input.attr('type', 'hidden').attr('name', 'tokenId').attr('value', token.id)
    const workspace = html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').attr('value', workspaceSlug)
    const confirm = html.input
      .attr('type', 'checkbox')
      .attr('name', 'confirm')
      .attr('value', 'revoke')
      .attr('required', '')
    const revoke = Button(html, { props: { type: 'submit' } })
      .class(submit)
      .children('Revoke token')
    const form = html.form
      .class('grid gap-2')
      .attr('method', 'post')
      .attr('action', REVOKE_TOKEN_PATH)
      .attr('aria-label', `Revoke ${token.name}`)
      .children(
        id,
        workspace,
        html.label.class('flex items-center gap-2').children(confirm, 'Confirm revocation'),
        revoke,
      )
    const permissions = formatTokenScopes(token.scopes)
    const created = date(token.createdAt, 'Unknown')
    const expires = date(token.expiresAt, 'No expiry')
    const lastUsed = date(token.lastUsedAt, 'Never')
    const facts = html.dl
      .class('grid grid-cols-2 gap-x-4 gap-y-1')
      .children(
        html.dt.children('Permissions'),
        html.dd.children(permissions),
        html.dt.children('Created'),
        html.dd.children(created),
        html.dt.children('Expires'),
        html.dd.children(expires),
        html.dt.children('Last used'),
        html.dd.children(lastUsed),
      )
    const disclosure = html.details.children(html.summary.children('Revoke…'), form)
    const heading = html.h4.class('font-semibold').children(token.name)
    return html.li.class('space-y-2 rounded-md border border-border p-3').children(heading, facts, disclosure)
  },
})

export const TokenSettings = Html.component({
  name: 'ProjektorTokenSettings',
  props: SelectedProps,
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  head: () => [Head.title(`${title} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { connectorsDenied, grants, mcpUrl, workspace, tokens, tokensDenied } = html.props
    const heading = html.h1.class('text-2xl font-bold').children('Connect Claude Code')
    const workspaceName = html.p.children(`Workspace: ${workspace.name}`)
    const connector = html.section
      .class('space-y-2')
      .children(
        html.h2.class('text-lg font-semibold').children('Connect your agent'),
        html.p.children('Any workspace member can add a custom connector in Claude without an API token.'),
        Predicate.isNullish(mcpUrl)
          ? html.p.children('MCP URL is unavailable for this workspace.')
          : html.div.children(
              html.p.children(
                'Paste this server URL into Claude and leave request headers empty. Sign in when prompted.',
              ),
              html.code.class('select-all break-all').children(mcpUrl),
            ),
      )
    const tokensHeading = html.h2.class('text-xl font-semibold').children(title)
    const apps = ConnectedApps(html, { props: { denied: connectorsDenied, grants, workspaceSlug: workspace.slug } })

    if (tokensDenied) {
      return html.main
        .class(pageLayout)
        .children(
          heading,
          workspaceName,
          connector,
          apps,
          tokensHeading,
          html.p.children('Only workspace owners and admins can manage API tokens.'),
        )
    }
    const rows = tokens.map((token) =>
      TokenRow(html, { key: token.id, props: { token, workspaceSlug: workspace.slug } }),
    )
    const list = html.section
      .class('space-y-3')
      .children(
        html.h3.class('text-lg font-semibold').children('Existing tokens'),
        Array.isReadonlyArrayEmpty(rows)
          ? html.p.children('No API tokens yet.')
          : html.ul.class('grid gap-3').children(rows),
      )
    return html.main
      .class(pageLayout)
      .children(
        heading,
        workspaceName,
        connector,
        apps,
        tokensHeading,
        html.p.children('Create a shared workspace token for an agent or script that cannot use connector sign-in.'),
        TokenCreateForm(html, { props: { workspaceSlug: workspace.slug } }),
        list,
      )
  },
})

export const PickWorkspace = Html.component({
  name: 'ProjektorTokenWorkspace',
  props: SelectionProps,
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`${props.title} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { path, title: heading, workspaces } = html.props
    const links = workspaces.map(({ name, slug }) => {
      const href = workspaceUrl(path, slug)
      const link = html.a.class('underline').attr('href', href).children(name)
      return html.li.key(slug).children(link)
    })
    return html.main
      .class(pageLayout)
      .children(
        html.h1.class('text-2xl font-bold').children(heading),
        Array.isReadonlyArrayEmpty(workspaces)
          ? html.p.children('No accessible workspace.')
          : html.p.children('Select a workspace to manage its settings.'),
        html.ul.class('list-disc pl-5').children(links),
      )
  },
})

export const TokenMessage = Html.component({
  name: 'ProjektorTokenMessage',
  props: MessageProps,
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`${props.title} · Projektor`), HtmlHead.lang('en')],
  view: (html) =>
    html.main
      .class(pageLayout)
      .children(
        html.h1.class('text-2xl font-bold').children(html.props.title),
        html.p.children(html.props.message),
        html.a.class('underline').attr('href', html.props.back).children('Return to settings'),
      ),
})

export const NewToken = Html.component({
  name: 'ProjektorTokenReveal',
  props: RevealProps,
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  head: () => [Head.title('Token created · Projektor'), HtmlHead.lang('en')],
  view: (html) => {
    const returnTo = settingsUrl(html.props.workspaceSlug)
    const returnLink = html.a.class('underline').attr('href', returnTo).children('Return to API tokens')
    return html.main
      .class(pageLayout)
      .children(
        html.h1.class('text-2xl font-bold').children('API token created'),
        html.p.children('Copy and store this token now. You will not be able to see it again.'),
        html.code
          .class('select-all break-all rounded-md border border-border bg-surface p-2')
          .children(html.props.secret),
        html.p.children(returnLink),
      )
  },
})
