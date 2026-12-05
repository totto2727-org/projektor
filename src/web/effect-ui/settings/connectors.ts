import { Array, Schema } from 'effect'
import { Html } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { ConnectorSchema, ConnectorsSchema } from '#contracts/web-schemas/settings.ts'
import { formatTimestampDate } from '@/features/timestamp.ts'

import { DISCONNECT_CONNECTOR_PATH } from './contract.ts'

const Model = Schema.Struct({})
const Connector = Html.component({
  name: 'ProjektorConnectedApp',
  props: Schema.Struct({ grant: ConnectorSchema, workspaceSlug: Schema.String }),
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const { grant, workspaceSlug } = html.props
    const connector = html.input.attr('type', 'hidden').attr('name', 'connectorId').attr('value', grant.id)
    const workspace = html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').attr('value', workspaceSlug)
    const confirm = html.input
      .attr('type', 'checkbox')
      .attr('name', 'confirm')
      .attr('value', 'disconnect')
      .attr('required', '')
    const label = html.label.class('flex items-center gap-2').children(confirm, 'Confirm disconnection')
    const submit = Button(html, { props: { type: 'submit' } })
      .class('rounded-md border border-border px-3 py-2')
      .children('Disconnect')
    const form = html.form
      .class('grid max-w-xs gap-2')
      .attr('method', 'post')
      .attr('action', DISCONNECT_CONNECTOR_PATH)
      .attr('aria-label', `Disconnect ${grant.client}`)
      .children(connector, workspace, label, submit)
    const summary = html.summary.children('Disconnect…')
    const disclosure = html.details.children(summary, form)
    const heading = html.h3.class('font-semibold').children(grant.client)
    const expiry = formatTimestampDate(grant.expiresAt)
    const scopes = grant.scopes.join(', ')
    const details = html.p.children(`Permissions: ${scopes}. Expires: ${expiry}.`)
    return html.li.class('space-y-2 rounded-md border border-border p-3').children(heading, details, disclosure)
  },
})

export const ConnectedApps = Html.component({
  name: 'ProjektorConnectedApps',
  props: Schema.Struct({ denied: Schema.Boolean, grants: ConnectorsSchema, workspaceSlug: Schema.String }),
  model: Model,
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ({ model }) => model,
  view: (html) => {
    const { denied, grants, workspaceSlug } = html.props
    const title = html.h2.class('text-xl font-semibold').children('Connected applications')
    const description = html.p.children('Applications you authorized to act for you in this workspace.')
    if (denied) {
      return html.section
        .class('space-y-2')
        .children(title, html.p.children('Only signed-in members can manage their connected applications.'))
    }
    const rows = grants.map((grant) => Connector(html, { key: grant.id, props: { grant, workspaceSlug } }))
    const list = Array.isArrayEmpty(rows)
      ? html.p.children('No connected applications.')
      : html.ul.class('grid gap-3').children(rows)
    return html.section.class('space-y-2').children(title, description, list)
  },
})
