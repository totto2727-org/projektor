import { Array, Schema } from 'effect'
import { Head } from 'effect/ui'
import { Html, HtmlHead } from 'effect/ui/html'

import { SettingsGroupsSchema } from '#contracts/web-schemas/settings.ts'
import { GroupViewSchema } from '@/features/settings/input-schemas.ts'

import { groupsUrl } from './groups-contract.ts'

const sectionTitle = 'Workspace members'

export const canManageGroups = (role: string): boolean => role === 'owner' || role === 'admin'

export const GroupViews = Html.component({
  name: 'ProjektorGroupSettingsViews',
  props: Schema.Struct({ workspaceSlug: Schema.String, active: GroupViewSchema }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  view: (html) => {
    const { active, workspaceSlug } = html.props
    const groups = html.a.class('underline').attr('href', groupsUrl(workspaceSlug)).children('Groups')
    const members = html.a.class('underline').attr('href', groupsUrl(workspaceSlug, 'members')).children('Members')
    return html.nav
      .class('flex flex-wrap gap-3')
      .attr('aria-label', 'Group settings views')
      .children(
        active === 'groups' ? groups.attr('aria-current', 'page') : groups,
        active === 'members' ? members.attr('aria-current', 'page') : members,
      )
  },
})

const describeAccess = (role: string, names: string[]): string => {
  if (canManageGroups(role)) {
    return 'All projects (bypasses groups)'
  }
  return Array.isReadonlyArrayNonEmpty(names) ? `Groups: ${names.join(', ')}` : 'Pending: no project access'
}

export const MembersPage = Html.component({
  name: 'ProjektorGroupSettingsMembersOverview',
  props: Schema.Struct({
    data: SettingsGroupsSchema,
    workspace: Schema.Struct({ name: Schema.String, slug: Schema.String }),
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: () => [Head.title(`${sectionTitle} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const { data, workspace } = html.props
    const byUser = new Map(data.memberGroups.map(({ userId, groups }) => [userId, groups]))
    const members = data.members.map(({ id, name, email, role }) => {
      const label = html.h2.class('font-semibold').children(name || email)
      const address = html.p.children(email)
      const privilege = html.p.children(`Workspace role: ${role}`)
      const names = (byUser.get(id) ?? []).map((group) => group.name)
      const access = html.p.children(describeAccess(role, names))
      return html.li
        .key(id)
        .class('space-y-1 rounded-md border border-border p-3')
        .children(label, address, privilege, access)
    })
    const title = html.h1.class('text-2xl font-bold').children(sectionTitle)
    const scope = html.p.children(`Workspace: ${workspace.name}`)
    const views = GroupViews(html, { props: { workspaceSlug: workspace.slug, active: 'members' } })
    const list = Array.isArrayEmpty(members)
      ? html.p.children('No workspace members yet.')
      : html.ul.class('grid gap-3').children(members)
    return html.main.class('page-container max-w-3xl space-y-6').children(title, scope, views, list)
  },
})
