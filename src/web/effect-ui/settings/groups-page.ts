import { Array, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { GroupDetailSchema, SettingsGroupsSchema } from '#contracts/web-schemas/settings.ts'

import { GroupGrants, GroupMembers } from './groups-access.ts'
import { CREATE_GROUP_PATH, DELETE_GROUP_PATH, DESCRIBE_GROUP_PATH, RENAME_GROUP_PATH } from './groups-contract.ts'
import { GroupViews, canManageGroups } from './groups-members.ts'

const directoryTitle = 'Groups'
const fieldStyle = 'rounded-md border border-border bg-surface px-3 py-2'
const buttonStyle = 'rounded-md border border-border px-3 py-2 font-medium hover:bg-surface'

const GroupDetails = Html.component({
  name: 'ProjektorGroupSettingsDetails',
  props: Schema.Struct({
    group: GroupDetailSchema,
    workspaceSlug: Schema.String,
    members: SettingsGroupsSchema.fields.members,
    projects: SettingsGroupsSchema.fields.projects,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { group, workspaceSlug, members, projects } = html.props
    const groupId = html.input.attr('type', 'hidden').attr('name', 'groupId').attr('value', group.id)
    const workspace = html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').attr('value', workspaceSlug)
    const name = html.input
      .class(fieldStyle)
      .attr('name', 'name')
      .attr('value', group.name)
      .attr('required', '')
      .attr('maxlength', '100')
    const nameField = html.label.class('grid gap-1').children('Group name', name)
    const rename = Button(html, { props: { type: 'submit' } })
      .class(buttonStyle)
      .children('Rename group')
    const renameForm = html.form
      .class('grid gap-2')
      .attr('method', 'post')
      .attr('action', RENAME_GROUP_PATH)
      .children(groupId, workspace, nameField, rename)
    const description = html.textarea
      .class(fieldStyle)
      .attr('name', 'description')
      .attr('maxlength', '500')
      .value(group.description ?? '')
    const descriptionField = html.label.class('grid gap-1').children('Description', description)
    const describe = Button(html, { props: { type: 'submit' } })
      .class(buttonStyle)
      .children('Save description')
    const describeForm = html.form
      .class('grid gap-2')
      .attr('method', 'post')
      .attr('action', DESCRIBE_GROUP_PATH)
      .children(groupId, workspace, descriptionField, describe)
    const confirm = html.input
      .attr('type', 'checkbox')
      .attr('name', 'confirm')
      .attr('value', 'delete')
      .attr('required', '')
    const confirmLabel = html.label.class('flex items-center gap-2').children(confirm, 'Confirm deletion')
    const remove = Button(html, { props: { type: 'submit' } })
      .class(buttonStyle)
      .children('Delete group')
    const removeForm = html.form
      .class('grid gap-2')
      .attr('method', 'post')
      .attr('action', DELETE_GROUP_PATH)
      .children(groupId, workspace, confirmLabel, remove)
    const summary = html.summary.children('Manage group')
    const groupMembers = GroupMembers(html, { props: { group, members, workspaceSlug } })
    const grants = GroupGrants(html, { props: { group, projects, workspaceSlug } })
    const actions = html.div
      .class('grid gap-5 p-2')
      .children(renameForm, describeForm, groupMembers, grants, removeForm)
    return html.details.children(summary, actions)
  },
})

const GroupCreate = Html.component({
  name: 'ProjektorGroupSettingsCreate',
  props: Schema.Struct({ workspaceSlug: Schema.String }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const workspace = html.input
      .attr('type', 'hidden')
      .attr('name', 'workspaceSlug')
      .attr('value', html.props.workspaceSlug)
    const name = html.input.class(fieldStyle).attr('name', 'name').attr('required', '').attr('maxlength', '100')
    const field = html.label.class('grid gap-1').children('Group name (required)', name)
    const heading = html.h2.class('text-lg font-semibold').children('Create a group')
    const submit = Button(html, { props: { type: 'submit' } })
      .class(buttonStyle)
      .children('Create group')
    const form = html.form
      .class('grid gap-2')
      .attr('method', 'post')
      .attr('action', CREATE_GROUP_PATH)
      .children(workspace, field, submit)
    return html.section.class('grid max-w-sm gap-3').children(heading, form)
  },
})

export const GroupsPage = Html.component({
  name: 'ProjektorGroupSettings',
  props: Schema.Struct({
    data: SettingsGroupsSchema,
    workspace: Schema.Struct({ name: Schema.String, slug: Schema.String }),
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title(`${directoryTitle} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { data, workspace } = html.props
    const admin = canManageGroups(data.role)
    const title = html.h1.class('text-2xl font-bold').children(directoryTitle)
    const scope = html.p.children(`Workspace: ${workspace.name}`)
    const guidance = html.p.children(
      admin
        ? 'You manage which groups can access which projects.'
        : 'Only owners and admins manage groups. Below are the groups that grant you access.',
    )
    const cards = data.groups.map((group) => {
      const detail = data.details.find(({ id }) => id === group.id)
      const heading = html.h3.class('font-semibold').children(group.name)
      const description = Predicate.isNullish(group.description) ? undefined : html.p.children(group.description)
      const counts = html.p.children(`${group.memberCount} members, ${group.grantCount} project grants`)
      const actions =
        Predicate.isNullish(detail) || !admin
          ? undefined
          : GroupDetails(html, {
              key: group.id,
              props: { group: detail, workspaceSlug: workspace.slug, members: data.members, projects: data.projects },
            })
      return html.li
        .key(group.id)
        .class('space-y-2 rounded-md border border-border p-3')
        .children(heading, description, counts, actions)
    })
    const subtitle = html.h2.class('text-lg font-semibold').children('Existing groups')
    const list = Array.isArrayEmpty(cards)
      ? html.p.children(admin ? 'No groups yet.' : 'You do not belong to any groups yet.')
      : html.ul.class('grid gap-3').children(cards)
    const directory = html.section.class('grid gap-3').children(subtitle, list)
    const create = admin ? GroupCreate(html, { props: { workspaceSlug: workspace.slug } }) : undefined
    const views = admin ? GroupViews(html, { props: { workspaceSlug: workspace.slug, active: 'groups' } }) : undefined
    return html.main
      .class('page-container max-w-3xl space-y-6')
      .children(title, scope, views, guidance, create, directory)
  },
})
