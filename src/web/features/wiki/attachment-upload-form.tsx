'use client'

import type { ValidationError } from '@tanstack/react-form'
import { useForm, useSelector } from '@tanstack/react-form'
import { Schema } from 'effect'
import { useCallback, useRef } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { AttachmentUpload } from '@/components/attachment-upload.tsx'
import { FormErrors } from '@/components/form-errors.tsx'
import { Button } from '@/components/ui/button.tsx'

import { AttachmentFields } from './form-schemas.ts'
import { useWikiSeed } from './wiki-seed-context.ts'

const renderWikiAttachmentPicker = (
  onFileChange: (event: React.ChangeEvent<HTMLInputElement>) => void,
  uploadFile: File | undefined,
): JSX.Element => (
  <label className='relative cursor-pointer'>
    <input type='file' name='file' required className='sr-only' onChange={onFileChange} />
    <Button as='span' variant='outline' size='sm'>
      {uploadFile ? uploadFile.name : 'Choose file'}
    </Button>
  </label>
)

export const AttachmentUploadForm = ({
  uploadError,
  onCancel,
}: {
  uploadError: string | undefined
  onCancel: () => void
}): undefined | JSX.Element => {
  const seed = useWikiSeed()
  const form = useForm({
    defaultValues: { file: undefined as File | undefined },
    validators: {
      onMount: Schema.toStandardSchemaV1(AttachmentFields),
      onChange: Schema.toStandardSchemaV1(AttachmentFields),
    },
  })
  const uploadFile = useSelector(form.store, (state) => state.values.file)
  const valid = useSelector(form.store, (state) => state.isValid)
  const errors = useSelector(form.store, (state): ValidationError[] => state.fieldMeta.file?.errors ?? [])
  const validatedSubmit = useRef(false)
  const submit = useCallback(
    async (event: React.SyntheticEvent<HTMLFormElement>): Promise<void> => {
      if (validatedSubmit.current) {
        validatedSubmit.current = false
        return
      }
      event.preventDefault()
      const nativeForm = event.currentTarget
      await form.validate('change')
      if (!form.state.isValid) {
        return
      }
      validatedSubmit.current = true
      nativeForm.requestSubmit()
    },
    [form],
  )
  const onSubmit = useCallback(
    (event: React.SyntheticEvent<HTMLFormElement>): void => {
      void submit(event)
    },
    [submit],
  )
  const onFileChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      form.setFieldValue('file', event.currentTarget.files?.[0])
    },
    [form],
  )
  if (!seed.page) {
    return undefined
  }
  return (
    <AttachmentUpload
      workspaceSlug={seed.workspaceSlug}
      entityType='wiki_page'
      entityId={seed.page.id}
      onSubmit={onSubmit}
    >
      <div className='flex flex-wrap gap-2 items-center'>
        {renderWikiAttachmentPicker(onFileChange, uploadFile)}
        <Button type='submit' variant='primary' disabled={!valid}>
          Upload
        </Button>
        <Button type='button' variant='outline' onClick={onCancel}>
          Cancel
        </Button>
        {isNonEmptyText(uploadError) && (
          <span role='alert' className='text-[0.8rem] text-danger-text self-center'>
            {uploadError}
          </span>
        )}
        {uploadFile && <FormErrors errors={errors} />}
      </div>
    </AttachmentUpload>
  )
}
