import { Array, Schema } from 'effect'
import { Html } from 'effect/ui/html'
import { Button } from 'effect/ui/kit'

import { GroupDetailSchema, SettingsGroupsSchema } from '#contracts/web-schemas/settings.ts'
import { GrantRoleSchema } from '@/features/settings/input-schemas.ts'

import { ADD_MEMBER_PATH, REMOVE_GRANT_PATH, REMOVE_MEMBER_PATH, SET_GRANT_PATH } from './groups-contract.ts'

const groupFields = { group: GroupDetailSchema, workspaceSlug: Schema.String }
const fieldStyle = 'rounded-md border border-border bg-surface px-3 py-2'
const buttonStyle = 'rounded-md border border-border px-3 py-2 font-medium hover:bg-surface'

export const GroupMembers = Html.component({
  name: 'ProjektorGroupMembers',
  props: Schema.Struct({ ...groupFields, members: SettingsGroupsSchema.fields.members }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { group, workspaceSlug, members } = html.props
    const workspace = html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').attr('value', workspaceSlug)
    const groupId = html.input.attr('type', 'hidden').attr('name', 'groupId').attr('value', group.id)
    const rows = group.members.map(({ userId, name, email }) => {
      const member = html.input.attr('type', 'hidden').attr('name', 'userId').attr('value', userId)
      const label = `${name} (${email})`
      const remove = Button(html, { props: { type: 'submit' } })
        .class(buttonStyle)
        .attr('aria-label', `Remove ${label} from ${group.name}`)
        .children('Remove member')
      const form = html.form
        .attr('method', 'post')
        .attr('action', REMOVE_MEMBER_PATH)
        .children(workspace, groupId, member, remove)
      return html.li.key(userId).class('flex flex-wrap items-center justify-between gap-2').children(label, form)
    })
    const available = members.filter(({ id }) => !group.members.some(({ userId }) => id === userId))
    const options = available.map(({ id, name, email }) =>
      html.option.key(id).attr('value', id).children(`${name} (${email})`),
    )
    const choice = html.option.attr('value', '').children('Choose a member')
    const select = html.select.class(fieldStyle).attr('name', 'userId').attr('required', '').children(choice, options)
    const field = html.label.class('grid gap-1').children('Workspace member', select)
    const add = Button(html, { props: { type: 'submit' } })
      .class(buttonStyle)
      .children('Add member')
    const form = html.form
      .class('grid gap-2')
      .attr('method', 'post')
      .attr('action', ADD_MEMBER_PATH)
      .children(workspace, groupId, field, add)
    const heading = html.h4.class('font-semibold').children('Group members')
    const list = Array.isArrayEmpty(rows)
      ? html.p.children('No group members yet.')
      : html.ul.class('grid gap-2').children(rows)
    const addMember = Array.isArrayEmpty(available) ? html.p.children('All workspace members are in this group.') : form
    return html.section.class('grid gap-2').children(heading, list, addMember)
  },
})

export const GroupGrants = Html.component({
  name: 'ProjektorGroupGrants',
  props: Schema.Struct({ ...groupFields, projects: SettingsGroupsSchema.fields.projects }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { group, workspaceSlug, projects } = html.props
    const workspace = html.input.attr('type', 'hidden').attr('name', 'workspaceSlug').attr('value', workspaceSlug)
    const groupId = html.input.attr('type', 'hidden').attr('name', 'groupId').attr('value', group.id)
    const rows = group.grants.map(({ projectId, projectKey, projectName, role }) => {
      const project = html.input.attr('type', 'hidden').attr('name', 'projectId').attr('value', projectId)
      const label = `${projectName} (${projectKey}): ${role}`
      const remove = Button(html, { props: { type: 'submit' } })
        .class(buttonStyle)
        .attr('aria-label', `Remove project grant for ${projectName} from ${group.name}`)
        .children('Remove project grant')
      const form = html.form
        .attr('method', 'post')
        .attr('action', REMOVE_GRANT_PATH)
        .children(workspace, groupId, project, remove)
      return html.li.key(projectId).class('flex flex-wrap items-center justify-between gap-2').children(label, form)
    })
    const options = projects.map(({ id, name, key }) =>
      html.option.key(id).attr('value', id).children(`${name} (${key})`),
    )
    const choice = html.option.attr('value', '').children('Choose a project')
    const project = html.select
      .class(fieldStyle)
      .attr('name', 'projectId')
      .attr('required', '')
      .children(choice, options)
    const projectField = html.label.class('grid gap-1').children('Project', project)
    const roles = GrantRoleSchema.literals.map((role) => html.option.key(role).attr('value', role).children(role))
    const roleChoice = html.option.attr('value', '').children('Choose a permission')
    const role = html.select.class(fieldStyle).attr('name', 'role').attr('required', '').children(roleChoice, roles)
    const roleField = html.label.class('grid gap-1').children('Permission', role)
    const grant = Button(html, { props: { type: 'submit' } })
      .class(buttonStyle)
      .children('Set project grant')
    const form = html.form
      .class('grid gap-2')
      .attr('method', 'post')
      .attr('action', SET_GRANT_PATH)
      .children(workspace, groupId, projectField, roleField, grant)
    const heading = html.h4.class('font-semibold').children('Project grants')
    const list = Array.isArrayEmpty(rows)
      ? html.p.children('No project grants yet.')
      : html.ul.class('grid gap-2').children(rows)
    const setGrant = Array.isArrayEmpty(projects)
      ? html.p.children('No projects are available in this workspace.')
      : form
    return html.section.class('grid gap-2').children(heading, list, setGrant)
  },
})
