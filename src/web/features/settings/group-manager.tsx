'use client'

import { Array } from 'effect'
import { useActionState, useState } from 'react'
import type { JSX } from 'react'

import { JSON_NULL } from '#contracts/json-null.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { EmptyState } from '@/components/ui/empty-state.tsx'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import {
  addGroupMember,
  createGroup,
  createGroupGrant,
  deleteGroup,
  describeGroup,
  removeGroupGrant,
  removeGroupMember,
  renameGroup,
} from './actions.ts'
import { useCreateGroupForm } from './group-create-form.tsx'
import {
  groupDetailDefaults,
  useRenameGroupForm,
  useEditDescriptionForm,
  useAddGroupMemberForm,
  useGrantProjectForm,
} from './group-detail-forms.tsx'
import { renderGroupGrantRows, renderGroupMemberRows } from './group-editor-rows.tsx'
import { GroupsList } from './group-list.tsx'
import { MembersOverview } from './group-members-overview.tsx'
import { adminRole } from './group-roles.ts'
import { GroupSettingsTabs } from './group-settings-tabs.tsx'
import { CARD, H2 } from './group-styles.ts'
import type { GroupView } from './input-schemas.ts'
import type { GroupData, GroupDetail, ProjectLite, WorkspaceMember } from './types.ts'

const INFO =
  'flex items-center gap-2 border border-border rounded-lg bg-bg px-4 py-3 mb-4 text-[0.82rem] text-text-base'
const ROLE_TAG =
  'inline-flex items-center px-2 py-[0.1rem] rounded-full text-[0.72rem] font-semibold bg-accent text-white uppercase tracking-wide'
const renderGroupsTabPanel = (groups: JSX.Element): JSX.Element => (
  <div role='tabpanel' id='group-tabpanel-groups' aria-labelledby='group-tab-groups'>
    {groups}
  </div>
)

interface GroupRowOperations {
  busy: boolean
  error: string | undefined
  setError: (error: string | undefined) => void
  setOperationBusy: (busy: boolean) => void
  removeMember: (userId: string) => Promise<void>
  removeGrant: (projectId: string) => Promise<void>
}

const useGroupRowOperations = (slug: string, groupId: string, formPending: boolean): GroupRowOperations => {
  const [operationBusy, setOperationBusy] = useState(false)
  const [error, setError] = useState<string>()
  const busy = operationBusy || formPending
  const removeMember = async function removeMember(userId: string): Promise<void> {
    if (busy) {
      return
    }
    setOperationBusy(true)
    setError(undefined)
    try {
      unwrapResult(await removeGroupMember({ workspaceSlug: slug, groupId, userId }))
    } catch (currentError) {
      setOperationBusy(false)
      setError(String(currentError))
      return
    }
    setOperationBusy(false)
  }
  const removeGrant = async function removeGrant(projectId: string): Promise<void> {
    if (busy) {
      return
    }
    setOperationBusy(true)
    setError(undefined)
    try {
      unwrapResult(await removeGroupGrant({ workspaceSlug: slug, groupId, projectId }))
    } catch (currentError) {
      setOperationBusy(false)
      setError(String(currentError))
      return
    }
    setOperationBusy(false)
  }
  return { busy, error, setError, setOperationBusy, removeMember, removeGrant }
}

/**
 * Details, membership and grant rows are prop-owned, while unsaved editor fields are local.
 *
 * @param {{ slug: string; detail: GroupDetail; members: WorkspaceMember[]; projects: ProjectLite[]; onClose: () => void }} props The selected group's details, workspace members, projects, and close action.
 * @returns {JSX.Element} The editor for the group's properties, membership, and project grants.
 */
const GroupDetailEditor = ({
  slug,
  detail,
  members,
  projects,
  onClose,
}: {
  slug: string
  detail: GroupDetail
  members: WorkspaceMember[]
  projects: ProjectLite[]
  onClose: () => void
}): JSX.Element => {
  const [nameResult, nameAction, namePending] = useActionState(renameGroup, JSON_NULL)
  const [descriptionResult, descriptionAction, descriptionPending] = useActionState(describeGroup, JSON_NULL)
  const [memberResult, memberAction, memberPending] = useActionState(addGroupMember, JSON_NULL)
  const [grantResult, grantAction, grantPending] = useActionState(createGroupGrant, JSON_NULL)
  const { busy, error, setError, setOperationBusy, removeMember, removeGrant } = useGroupRowOperations(
    slug,
    detail.id,
    namePending || descriptionPending || memberPending || grantPending,
  )
  const defaults = useFormDefaults(() => groupDetailDefaults(slug, detail))
  const nameForm = useRenameGroupForm({
    slug,
    detail,
    busy,
    action: nameAction,
    result: nameResult,
    defaults: defaults.name,
    onClose,
  })
  const descriptionForm = useEditDescriptionForm({
    slug,
    detail,
    busy,
    action: descriptionAction,
    result: descriptionResult,
    defaults: defaults.description,
  })
  const memberForm = useAddGroupMemberForm({
    slug,
    detail,
    busy,
    action: memberAction,
    result: memberResult,
    defaults: defaults.member,
    members,
  })
  const grantForm = useGrantProjectForm({
    slug,
    detail,
    busy,
    action: grantAction,
    result: grantResult,
    defaults: defaults.grant,
    projects,
  })
  return (
    <section className={CARD}>
      {nameForm}
      {descriptionForm}
      {isNonEmptyText(error) && (
        <div role='alert' className='text-danger-text text-[0.8rem] mb-2'>
          {error}
        </div>
      )}
      <h3 className='text-[0.85rem] font-semibold text-text-base mb-2'>Members</h3>
      {renderGroupMemberRows({ busy, members: detail.members, onRemove: removeMember })}
      {memberForm}
      <h3 className='text-[0.85rem] font-semibold text-text-base mb-2'>Project grants</h3>
      {renderGroupGrantRows({
        busy,
        grants: detail.grants,
        groupId: detail.id,
        onBusy: setOperationBusy,
        onError: setError,
        onRemove: removeGrant,
        workspaceSlug: slug,
      })}
      {grantForm}
    </section>
  )
}

const renderGroupIntroduction = (admin: boolean, role: GroupData['role']): JSX.Element => (
  <>
    <header className='mb-6'>
      <h1 className='m-0 mb-1 text-2xl font-bold text-text-base'>Groups</h1>
      <p className='m-0 text-sm text-text-muted'>
        Groups grant members access to projects. A member with no groups sees nothing until an admin adds them to a
        group that grants a project.
      </p>
    </header>
    <div className={INFO}>
      <span className={ROLE_TAG}>{role}</span>
      <span>
        {admin
          ? 'You manage which groups can access which projects.'
          : 'Only owners and admins manage groups. Below are the groups that grant you access.'}
      </span>
    </div>
  </>
)

export const GroupManager = ({
  workspaceSlug,
  initialData: data,
  view = 'groups',
}: {
  workspaceSlug: string
  initialData: GroupData
  view?: GroupView
}): JSX.Element => {
  const [selected, setSelected] = useState<string>()
  const [error, setError] = useState<string>()
  const [operationBusy, setOperationBusy] = useState(false)
  const [createResult, createAction, createPending] = useActionState(createGroup, JSON_NULL)
  const busy = operationBusy || createPending
  const admin = adminRole(data.role)
  const activeTab = admin ? view : 'groups'
  const detail = data.details.find((item) => item.id === selected)
  const createForm = useCreateGroupForm({ workspaceSlug, createResult, createAction, busy })
  const remove = async function remove(id: string): Promise<void> {
    if (busy) {
      return
    }
    setOperationBusy(true)
    setError(undefined)
    try {
      unwrapResult(await deleteGroup({ workspaceSlug, groupId: id }))
      if (selected === id) {
        setSelected(undefined)
      }
    } catch (currentError) {
      setOperationBusy(false)
      setError(String(currentError))
      return
    }
    setOperationBusy(false)
  }
  const groups = (
    <>
      <section className={CARD}>
        <h2 className={H2}>{admin ? 'Groups' : 'Your groups'}</h2>
        {admin && createForm}
        {createResult?.ok === false && (
          <div role='alert' className='text-danger-text text-[0.8rem] mb-2'>
            {createResult.message}
          </div>
        )}
        {Array.isArrayEmpty(data.groups) ? (
          <EmptyState
            title={
              admin ? 'No groups yet.' : "You don't belong to any groups yet. An owner or admin can add you to one."
            }
          />
        ) : (
          <GroupsList
            groups={data.groups}
            admin={admin}
            busy={busy}
            onSelect={setSelected}
            onDelete={asyncEventHandler(remove)}
          />
        )}
      </section>
      {admin && detail && (
        <GroupDetailEditor
          key={detail.id}
          slug={workspaceSlug}
          detail={detail}
          members={data.members}
          projects={data.projects}
          onClose={() => {
            setSelected(undefined)
          }}
        />
      )}
    </>
  )
  return (
    <div>
      {renderGroupIntroduction(admin, data.role)}
      {isNonEmptyText(error) && (
        <p role='alert' className='text-danger-text'>
          {error}
        </p>
      )}
      {admin && <GroupSettingsTabs activeTab={activeTab} workspaceSlug={workspaceSlug} />}
      {admin && activeTab === 'members' && (
        <div role='tabpanel' id='group-tabpanel-members' aria-labelledby='group-tab-members'>
          <MembersOverview members={data.members} memberGroups={data.memberGroups} />
        </div>
      )}
      {activeTab === 'groups' && (admin ? renderGroupsTabPanel(groups) : groups)}
    </div>
  )
}
