'use client'

import { Function } from 'effect'
import { useActionState, useCallback, useEffect } from 'react'
import type { ChangeEvent, JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { FormErrors } from '@/components/form-errors.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { Input, Textarea } from '@/components/ui/input.tsx'

import { createFeedbackSource } from './actions.ts'
import { FeedbackTokenReveal } from './feedback-token-reveal.tsx'
import { useNewSourceFields } from './use-new-source-fields.ts'

interface Props {
  projectId: string
  workspaceSlug?: string
  onClose: () => void
  onCreated?: () => void
}

const NewSourceForm = ({
  fields: { name, description, origins, valid, validationErrors, setFieldValue },
  creating,
  error,
  action,
  projectId,
  workspaceSlug,
  onCancel,
}: {
  fields: ReturnType<typeof useNewSourceFields>
  creating: boolean
  error: string | undefined
  action: (data: FormData) => void
  projectId: string
  workspaceSlug?: string
  onCancel: () => void
}): JSX.Element => {
  const onNameChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setFieldValue('name', event.target.value)
    },
    [setFieldValue],
  )
  const onDescriptionChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setFieldValue('description', event.target.value)
    },
    [setFieldValue],
  )
  const onOriginsChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      setFieldValue('origins', event.target.value)
    },
    [setFieldValue],
  )

  return (
    <form action={action}>
      <input type='hidden' name='projectId' value={projectId} />
      {isNonEmptyText(workspaceSlug) && <input type='hidden' name='workspaceSlug' value={workspaceSlug} />}
      <FormErrors errors={validationErrors} />
      {isNonEmptyText(error) && (
        <p role='alert' className='text-danger-text mb-3 text-sm'>
          {error}
        </p>
      )}
      <div className='mb-[0.875rem]'>
        <label
          className='block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
          htmlFor='fs-name'
        >
          Name *
        </label>
        <Input id='fs-name' name='name' value={name} onChange={onNameChange} required maxLength={100} />
      </div>
      <div className='mb-[0.875rem]'>
        <label
          className='block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
          htmlFor='fs-desc'
        >
          Description
        </label>
        <Input id='fs-desc' name='description' value={description} onChange={onDescriptionChange} maxLength={500} />
      </div>
      <div className='mb-[0.875rem]'>
        <label
          className='block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
          htmlFor='fs-origins'
        >
          Allowed origins (one per line, optional)
        </label>
        <Textarea id='fs-origins' name='origins' rows={2} value={origins} onChange={onOriginsChange} />
      </div>
      <div className='flex gap-2'>
        <Button type='submit' variant='primary' size='sm' disabled={creating || !valid}>
          {creating ? 'Creating…' : 'Create source'}
        </Button>
        <Button type='button' variant='outline' size='sm' onClick={onCancel} disabled={creating}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

export const NewSourceModal = ({ projectId, workspaceSlug, onClose, onCreated }: Props): JSX.Element => {
  const [result, action, creating] = useActionState(createFeedbackSource, undefined)
  const fields = useNewSourceFields()
  const newToken = result?.ok === true ? result.value.token : undefined
  const error = result?.ok === false ? result.message : undefined
  useEffect(() => {
    if (isNonEmptyText(newToken)) {
      onCreated?.()
    }
  }, [newToken, onCreated])

  return (
    <Dialog open onClose={isNonEmptyText(newToken) ? Function.constVoid : onClose} ariaLabel='New feedback source'>
      <h2 className='mb-5 text-lg font-bold text-text-base'>New feedback source</h2>

      {isNonEmptyText(newToken) ? (
        <FeedbackTokenReveal token={newToken}>
          <Button
            type='button'
            variant='primary'
            size='sm'
            // oxlint-disable-next-line react/forbid-component-props -- Separate the Done action from the newly revealed token.
            className='mt-3'
            onClick={onClose}
          >
            Done
          </Button>
        </FeedbackTokenReveal>
      ) : (
        <NewSourceForm
          fields={fields}
          creating={creating}
          error={error}
          action={action}
          projectId={projectId}
          workspaceSlug={workspaceSlug}
          onCancel={onClose}
        />
      )}
    </Dialog>
  )
}
