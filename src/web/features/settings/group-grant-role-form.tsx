'use client'

import { useForm } from '@tanstack/react-form'
import { Schema } from 'effect'
import { useCallback } from 'react'
import type { ChangeEvent, JSX, SubmitEvent } from 'react'

import { unwrapResult } from '@/client/functions.ts'
import { useFormDefaults } from '@/hooks/use-form-defaults.ts'

import { setGroupGrant } from './actions.ts'
import { ROLES } from './group-roles.ts'
import { INPUT } from './group-styles.ts'
import { GroupGrantInputSchema } from './input-schemas.ts'
import type { GrantRole, GroupGrant } from './types.ts'

const renderGrantRoleOption = (role: GrantRole): JSX.Element => (
  <option key={role} value={role}>
    {role}
  </option>
)

const GrantRoleSelect = ({
  role,
  projectName,
  busy,
  onRoleChange,
  onBlur,
  onSubmit,
}: {
  role: GrantRole
  projectName: string
  busy: boolean
  onRoleChange: (role: GrantRole) => void
  onBlur: () => void
  onSubmit: () => void
}): JSX.Element => {
  const change = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const selected = ROLES.find((item) => item === event.currentTarget.value)
      if (selected) {
        onRoleChange(selected)
        onSubmit()
      }
    },
    [onRoleChange, onSubmit],
  )
  return (
    <select
      className={INPUT}
      aria-label={`Role for ${projectName}`}
      value={role}
      disabled={busy}
      onBlur={onBlur}
      onChange={change}
    >
      {ROLES.map((option) => renderGrantRoleOption(option))}
    </select>
  )
}

export const GrantRoleForm = ({
  grant,
  workspaceSlug,
  groupId,
  busy,
  onBusy,
  onError,
}: {
  grant: GroupGrant
  workspaceSlug: string
  groupId: string
  busy: boolean
  onBusy: (busy: boolean) => void
  onError: (error?: string) => void
}): JSX.Element => {
  const defaults = useFormDefaults(() => ({
    workspaceSlug,
    groupId,
    projectId: grant.projectId,
    role: grant.role,
  }))
  const standard = Schema.toStandardSchemaV1(GroupGrantInputSchema)
  const form = useForm({
    defaultValues: defaults,
    validators: { onMount: standard, onChange: standard, onSubmit: standard },
    onSubmit: async ({ value }) => {
      onBusy(true)
      onError()
      try {
        unwrapResult(await setGroupGrant(value))
      } catch (error) {
        onBusy(false)
        onError(String(error))
        return
      }
      onBusy(false)
    },
  })
  const submit = useCallback(
    (event?: SubmitEvent<HTMLFormElement>) => {
      event?.preventDefault()
      void form.handleSubmit()
    },
    [form],
  )
  return (
    <form noValidate onSubmit={submit}>
      <form.Field name='role'>
        {(field) => (
          <GrantRoleSelect
            role={grant.role}
            projectName={grant.projectName}
            busy={busy}
            onRoleChange={field.handleChange}
            onBlur={field.handleBlur}
            onSubmit={submit}
          />
        )}
      </form.Field>
    </form>
  )
}
