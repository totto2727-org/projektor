'use client'

import { useForm } from '@tanstack/react-form'
import { Schema } from 'effect'
import { useCallback, useEffect } from 'react'
import type { ChangeEvent, JSX } from 'react'

import { Button } from '@/components/ui/button.tsx'
import { Input, Textarea } from '@/components/ui/input.tsx'
import { FormErrors } from '@/features/planning/form-ui.tsx'

import { adminRole, ROLES } from './group-roles.ts'
import { INPUT } from './group-styles.ts'
import {
  GroupDescriptionInputSchema,
  GroupGrantInputSchema,
  GroupMemberInputSchema,
  RenameGroupInputSchema,
} from './input-schemas.ts'
import type { GroupDetail, ProjectLite, WorkspaceMember } from './types.ts'

interface GroupFormStatus<Errors> {
  canSubmit: boolean
  dirty: boolean
  errors: Errors
}

const selectGroupFormStatus = <Errors,>(state: {
  canSubmit: boolean
  isDirty: boolean
  errors: Errors
}): GroupFormStatus<Errors> => ({ canSubmit: state.canSubmit, dirty: state.isDirty, errors: state.errors })

interface GroupTextField {
  handleBlur: () => void
  state: { value: string }
}

const nameValidator = Schema.toStandardSchemaV1(RenameGroupInputSchema)
const descriptionValidator = Schema.toStandardSchemaV1(GroupDescriptionInputSchema)
const memberValidator = Schema.toStandardSchemaV1(GroupMemberInputSchema)
const grantValidator = Schema.toStandardSchemaV1(GroupGrantInputSchema)

type FormResult = { ok: true } | { ok: false; message: string } | undefined
type FormAction = (data: FormData) => void
interface Common {
  slug: string
  detail: GroupDetail
  busy: boolean
  action: FormAction
  result: FormResult
}
interface GroupDefaults {
  name: typeof RenameGroupInputSchema.Type
  description: typeof GroupDescriptionInputSchema.Type
  member: typeof GroupMemberInputSchema.Type
  grant: Omit<typeof GroupGrantInputSchema.Type, 'role'> & { role: string }
}

export const groupDetailDefaults = (slug: string, detail: GroupDetail): GroupDefaults => ({
  name: { workspaceSlug: slug, groupId: detail.id, name: detail.name },
  description: { workspaceSlug: slug, groupId: detail.id, description: detail.description ?? '' },
  member: { workspaceSlug: slug, groupId: detail.id, userId: '' },
  grant: { workspaceSlug: slug, groupId: detail.id, projectId: '', role: 'member' },
})

export const useRenameGroupForm = ({
  slug,
  detail,
  busy,
  action,
  result,
  defaults,
  onClose,
}: Common & { defaults: GroupDefaults['name']; onClose: () => void }): JSX.Element => {
  const nameForm = useForm({
    defaultValues: defaults,
    validators: { onMount: nameValidator, onChange: nameValidator, onSubmit: nameValidator },
  })

  const changeName = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      nameForm.setFieldValue('name', event.currentTarget.value)
    },
    [nameForm],
  )
  const renderGroupNameField = (): JSX.Element => (
    <nameForm.Field name='name'>
      {(field) => (
        <Input
          id={`group-name-${detail.id}`}
          name='name'
          // oxlint-disable-next-line react/forbid-component-props -- Input applies the width constraint to its native form control.
          className='max-w-[22rem]'
          value={field.state.value}
          maxLength={100}
          disabled={busy}
          onBlur={field.handleBlur}
          onChange={changeName}
        />
      )}
    </nameForm.Field>
  )
  const renderRenameGroupSubmission = ({
    canSubmit,
    dirty,
    errors,
  }: GroupFormStatus<typeof nameForm.state.errors>): JSX.Element => (
    <>
      <Button type='submit' variant='primary' disabled={busy || !canSubmit || !dirty}>
        Rename
      </Button>
      {dirty && <FormErrors errors={errors} />}
    </>
  )
  return (
    <form className='flex flex-wrap items-center gap-2 mb-4' action={action}>
      <input type='hidden' name='workspaceSlug' value={slug} />
      <input type='hidden' name='groupId' value={detail.id} />
      <label className='sr-only' htmlFor={`group-name-${detail.id}`}>
        Group name
      </label>
      {renderGroupNameField()}
      <nameForm.Subscribe<GroupFormStatus<typeof nameForm.state.errors>> selector={selectGroupFormStatus}>
        {renderRenameGroupSubmission}
      </nameForm.Subscribe>
      {result?.ok === false && (
        <p role='alert' className='text-danger-text text-xs'>
          {result.message}
        </p>
      )}
      <Button variant='outline' disabled={busy} onClick={onClose}>
        Close
      </Button>
    </form>
  )
}

export const useEditDescriptionForm = ({
  slug,
  detail,
  busy,
  action,
  result,
  defaults,
}: Common & { defaults: GroupDefaults['description'] }): JSX.Element => {
  const descriptionForm = useForm({
    defaultValues: defaults,
    validators: {
      onMount: descriptionValidator,
      onChange: descriptionValidator,
      onSubmit: descriptionValidator,
    },
  })

  const changeDescription = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      descriptionForm.setFieldValue('description', event.currentTarget.value)
    },
    [descriptionForm],
  )
  const renderGroupDescriptionField = (): JSX.Element => (
    <descriptionForm.Field name='description'>
      {(field) => (
        <Textarea
          id={`group-description-${detail.id}`}
          name='description'
          value={field.state.value}
          maxLength={500}
          disabled={busy}
          onBlur={field.handleBlur}
          onChange={changeDescription}
        />
      )}
    </descriptionForm.Field>
  )
  const renderEditDescriptionSubmission = ({
    canSubmit,
    dirty,
    errors,
  }: GroupFormStatus<typeof descriptionForm.state.errors>): JSX.Element => (
    <>
      {/* oxlint-disable-next-line react/forbid-component-props -- Button forwards the description form spacing to its visible control. */}
      <Button type='submit' variant='outline' size='sm' className='mt-2' disabled={busy || !canSubmit || !dirty}>
        Save description
      </Button>
      {dirty && <FormErrors errors={errors} />}
    </>
  )
  return (
    <form className='mb-4' action={action}>
      <input type='hidden' name='workspaceSlug' value={slug} />
      <input type='hidden' name='groupId' value={detail.id} />
      <label className='text-[0.8rem] font-semibold text-text-muted' htmlFor={`group-description-${detail.id}`}>
        Description
      </label>
      {renderGroupDescriptionField()}
      <descriptionForm.Subscribe<GroupFormStatus<typeof descriptionForm.state.errors>> selector={selectGroupFormStatus}>
        {renderEditDescriptionSubmission}
      </descriptionForm.Subscribe>
      {result?.ok === false && (
        <p role='alert' className='text-danger-text text-xs'>
          {result.message}
        </p>
      )}
    </form>
  )
}

export const useAddGroupMemberForm = ({
  slug,
  detail,
  busy,
  action,
  result,
  defaults,
  members,
}: Common & { defaults: GroupDefaults['member']; members: WorkspaceMember[] }): JSX.Element => {
  const memberForm = useForm({
    defaultValues: defaults,
    validators: { onMount: memberValidator, onChange: memberValidator, onSubmit: memberValidator },
  })
  useEffect(() => {
    if (result?.ok === true) {
      memberForm.reset()
    }
  }, [result, memberForm])

  const addable = members.filter(
    (member) => !adminRole(member.role) && !detail.members.some((row) => row.userId === member.id),
  )

  const changeMember = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      memberForm.setFieldValue('userId', event.currentTarget.value)
    },
    [memberForm],
  )
  const renderAddableMemberSelect = (field: GroupTextField): JSX.Element => (
    <select
      className={INPUT}
      aria-label='Add a member'
      name='userId'
      value={field.state.value}
      disabled={busy}
      onBlur={field.handleBlur}
      onChange={changeMember}
    >
      <option value=''>Add a member…</option>
      {addable.map((member) => (
        <option key={member.id} value={member.id}>
          {member.name || member.email}
        </option>
      ))}
    </select>
  )
  const renderAddGroupMemberSubmission = ({
    canSubmit,
    dirty,
    errors,
  }: GroupFormStatus<typeof memberForm.state.errors>): JSX.Element => (
    <>
      <Button type='submit' variant='primary' disabled={busy || !canSubmit}>
        Add
      </Button>
      {dirty && <FormErrors errors={errors} />}
    </>
  )
  return (
    <form className='flex items-center gap-2 mb-4' action={action}>
      <input type='hidden' name='workspaceSlug' value={slug} />
      <input type='hidden' name='groupId' value={detail.id} />
      <memberForm.Field name='userId'>{renderAddableMemberSelect}</memberForm.Field>
      <memberForm.Subscribe<GroupFormStatus<typeof memberForm.state.errors>> selector={selectGroupFormStatus}>
        {renderAddGroupMemberSubmission}
      </memberForm.Subscribe>
      {result?.ok === false && (
        <p role='alert' className='text-danger-text text-xs'>
          {result.message}
        </p>
      )}
    </form>
  )
}

export const useGrantProjectForm = ({
  slug,
  detail,
  busy,
  action,
  result,
  defaults,
  projects,
}: Common & { defaults: GroupDefaults['grant']; projects: ProjectLite[] }): JSX.Element => {
  const grantForm = useForm({
    defaultValues: defaults,
    validators: { onMount: grantValidator, onChange: grantValidator, onSubmit: grantValidator },
  })
  useEffect(() => {
    if (result?.ok === true) {
      grantForm.reset()
    }
  }, [result, grantForm])

  const changeRole = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      grantForm.setFieldValue('role', event.currentTarget.value)
    },
    [grantForm],
  )
  const renderGrantRoleSelect = (field: GroupTextField): JSX.Element => (
    <select
      className={INPUT}
      aria-label='New grant role'
      name='role'
      value={field.state.value}
      disabled={busy}
      onBlur={field.handleBlur}
      onChange={changeRole}
    >
      {ROLES.map((role) => (
        <option key={role} value={role}>
          {role}
        </option>
      ))}
    </select>
  )

  const grantable = projects.filter((project) => !detail.grants.some((row) => row.projectId === project.id))

  const changeProject = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      grantForm.setFieldValue('projectId', event.currentTarget.value)
    },
    [grantForm],
  )
  const renderGrantableProjectSelect = (field: GroupTextField): JSX.Element => (
    <select
      id={`group-grant-project-${detail.id}`}
      name='projectId'
      className={INPUT}
      aria-label='Grant a project'
      value={field.state.value}
      disabled={busy}
      onBlur={field.handleBlur}
      onChange={changeProject}
    >
      <option value=''>Grant a project…</option>
      {grantable.map((project) => (
        <option key={project.id} value={project.id}>
          {project.name} ({project.key})
        </option>
      ))}
    </select>
  )
  const renderGrantProjectSubmission = ({
    canSubmit,
    dirty,
    errors,
  }: GroupFormStatus<typeof grantForm.state.errors>): JSX.Element => (
    <>
      <Button type='submit' variant='primary' disabled={busy || !canSubmit}>
        Grant
      </Button>
      {dirty && <FormErrors errors={errors} />}
    </>
  )
  return (
    <form className='flex flex-wrap items-center gap-2' action={action}>
      <input type='hidden' name='workspaceSlug' value={slug} />
      <input type='hidden' name='groupId' value={detail.id} />
      <grantForm.Field name='projectId'>{renderGrantableProjectSelect}</grantForm.Field>
      <grantForm.Field name='role'>{renderGrantRoleSelect}</grantForm.Field>
      <grantForm.Subscribe<GroupFormStatus<typeof grantForm.state.errors>> selector={selectGroupFormStatus}>
        {renderGrantProjectSubmission}
      </grantForm.Subscribe>
      {result?.ok === false && (
        <p role='alert' className='text-danger-text text-xs'>
          {result.message}
        </p>
      )}
    </form>
  )
}
