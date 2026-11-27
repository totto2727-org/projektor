'use client'

import { useActionState } from 'react'
import type { JSX, ReactEventHandler, ReactNode } from 'react'

import { JSON_NULL } from '#contracts/json-null.ts'
import { uploadAttachment } from '@/attachment-actions.ts'

export interface AttachmentUploadProps {
  workspaceSlug: string
  entityType: 'issue' | 'wiki_page'
  entityId: string
  className?: string
  children?: ReactNode
  onSubmit?: ReactEventHandler<HTMLFormElement>
}

const renderDefaultAttachmentControls = (): JSX.Element => (
  <>
    <label className='btn btn-secondary cursor-pointer'>
      <span>Choose file</span>
      <input type='file' name='file' required className='sr-only' />
    </label>
    <button type='submit' className='btn btn-primary ml-2'>
      Upload
    </button>
  </>
)

/**
 * Effront form action owns upload decoding, request limits and canonical SSR refresh.
 *
 * @param {AttachmentUploadProps} props The attachment target, workspace, and optional form content and submit handler.
 * @returns {JSX.Element} The upload form with pending and error feedback.
 */
export const AttachmentUpload = ({
  workspaceSlug,
  entityType,
  entityId,
  className,
  children,
  onSubmit,
}: AttachmentUploadProps): JSX.Element => {
  const [result, formAction, pending] = useActionState(uploadAttachment, JSON_NULL)
  return (
    <form action={formAction} className={className} onSubmit={onSubmit}>
      <input type='hidden' name='workspaceSlug' value={workspaceSlug} />
      <input type='hidden' name='entityType' value={entityType} />
      <input type='hidden' name='entityId' value={entityId} />
      <fieldset disabled={pending} className='border-0 p-0 m-0 min-w-0'>
        {children ?? renderDefaultAttachmentControls()}
      </fieldset>
      <p className='text-xs text-text-muted'>
        Uploads are subject to Effront’s request-body limit, currently 10 MiB including form data.
      </p>
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Keep upload feedback out of form.elements alongside the controls supplied by callers. */}
      {pending && <p role='status'>Uploading…</p>}
      {result && !result.ok && (
        <p role='alert' className='text-danger-text'>
          {result.message}
        </p>
      )}
    </form>
  )
}
