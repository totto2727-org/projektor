'use client'

import { useCallback, useRef, useState } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { formatTimestampDate } from '@/features/timestamp.ts'

import { revokeFeedbackSource, rotateFeedbackSourceToken, setFeedbackSourceActive } from './actions.ts'
import { FeedbackTokenReveal } from './feedback-token-reveal.tsx'

export interface FeedbackSource {
  id: string
  name: string
  description: string | null
  isActive: boolean
  allowedOrigins: string[] | null
  tokenPreview: string
  createdAt: number
  revokedAt: number | null
}

export interface FeedbackVersionSummary {
  appVersion: string | null
  totalCount: number
  withCommentCount: number
  thumbsUpPct: number | null
  avgFiveStar: number | null
  lastSeenAt: number
}

interface Props {
  source: FeedbackSource
  projectId: string
  workspaceSlug?: string
  onChanged?: () => void
}

const formatDate = function formatDate(ts: number): string {
  return formatTimestampDate(ts)
}

const renderSourceDetails = (source: FeedbackSource, onToggleActive: () => Promise<void>): JSX.Element => (
  <>
    <div className='flex flex-col gap-1'>
      <span className='text-[0.8rem] font-semibold text-text-muted'>Token</span>
      <code className='font-mono text-[0.85rem]'>{source.tokenPreview}</code>
    </div>

    <div className='flex flex-col gap-1'>
      <span className='text-[0.8rem] font-semibold text-text-muted'>Status</span>
      <Button variant='outline' size='sm' onClick={asyncEventHandler(onToggleActive)}>
        {source.isActive ? 'Active' : 'Inactive'}
      </Button>
    </div>

    <div className='flex flex-col gap-1'>
      <span className='text-[0.8rem] font-semibold text-text-muted'>Created</span>
      <span className='text-[0.875rem] text-text-base'>{formatDate(source.createdAt)}</span>
    </div>
  </>
)

const DangerZone = ({
  busy,
  rotating,
  onRotateStart,
  onRotateCancel,
  onRotateConfirm,
  onRevoke,
}: {
  busy: boolean
  rotating: boolean
  onRotateStart: () => void
  onRotateCancel: () => void
  onRotateConfirm: () => void
  onRevoke: () => void
}): JSX.Element => (
  <div className='flex flex-col gap-2'>
    <span className='text-[0.8rem] font-semibold text-text-muted'>Danger zone</span>
    {rotating ? (
      <span className='inline-flex gap-[0.375rem] items-center flex-wrap'>
        <span className='text-[0.8rem] text-text-muted'>Rotate? Old token dies.</span>
        <Button variant='danger' size='sm' onClick={onRotateConfirm} disabled={busy}>
          {busy ? 'Rotating…' : 'Yes'}
        </Button>
        <Button variant='outline' size='sm' onClick={onRotateCancel} disabled={busy}>
          No
        </Button>
      </span>
    ) : (
      <span className='inline-flex gap-[0.375rem]'>
        <Button variant='outline' size='sm' onClick={onRotateStart}>
          Rotate token
        </Button>
        <Button
          variant='outline'
          size='sm'
          // oxlint-disable-next-line react/forbid-component-props -- Mark source revocation as a destructive action.
          className='text-danger-text border-danger-border'
          onClick={onRevoke}
        >
          Revoke source
        </Button>
      </span>
    )}
  </div>
)

const renderRotatedToken = (token: string | undefined, onDone: () => void): false | JSX.Element =>
  isNonEmptyText(token) && (
    <FeedbackTokenReveal token={token}>
      <Button
        variant='outline'
        size='sm'
        // oxlint-disable-next-line react/forbid-component-props -- Separate the Done action from the newly rotated token.
        className='mt-2'
        onClick={onDone}
      >
        Done
      </Button>
    </FeedbackTokenReveal>
  )

export const FeedbackSourceSettings = ({ source, projectId, workspaceSlug, onChanged }: Props): JSX.Element => {
  const rotationInFlight = useRef(false)
  const [rotationBusy, setRotationBusy] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [newToken, setNewToken] = useState<string>()
  const [error, setError] = useState<string>()

  const toggleActive = useCallback(async (): Promise<void> => {
    try {
      unwrapResult(
        await setFeedbackSourceActive({
          workspaceSlug,
          projectId,
          sourceId: source.id,
          active: !source.isActive,
        }),
      )
      onChanged?.()
    } catch (caughtError) {
      setError(String(caughtError))
    }
  }, [onChanged, projectId, source.id, source.isActive, workspaceSlug])

  const confirmRotate = useCallback(async (): Promise<void> => {
    if (rotationInFlight.current) {
      return
    }
    rotationInFlight.current = true
    setRotationBusy(true)
    setError(undefined)
    try {
      const result = unwrapResult(await rotateFeedbackSourceToken({ workspaceSlug, projectId, sourceId: source.id }))
      setRotating(false)
      setNewToken(result.token)
      onChanged?.()
    } catch (caughtError) {
      rotationInFlight.current = false
      setRotationBusy(false)
      setError(String(caughtError))
      return
    }
    rotationInFlight.current = false
    setRotationBusy(false)
  }, [onChanged, projectId, source.id, workspaceSlug])

  const revoke = useCallback(async (): Promise<void> => {
    // oxlint-disable-next-line no-alert -- Wait for approval before revoking the feedback source token.
    if (!globalThis.confirm(`Revoke ${source.name}? Its token will stop accepting feedback.`)) {
      return
    }
    try {
      unwrapResult(await revokeFeedbackSource({ workspaceSlug, projectId, sourceId: source.id }))
      onChanged?.()
    } catch (caughtError) {
      setError(String(caughtError))
    }
  }, [onChanged, projectId, source.id, source.name, workspaceSlug])

  const handleNewTokenDone = useCallback(() => {
    setNewToken(undefined)
  }, [])
  const handleRotateStart = useCallback(() => {
    setRotating(true)
  }, [])
  const handleRotateCancel = useCallback(() => {
    setRotating(false)
  }, [])
  const handleRotateConfirm = useCallback(() => {
    void confirmRotate()
  }, [confirmRotate])

  return (
    <section className='flex flex-col gap-4 max-w-[520px]'>
      {isNonEmptyText(error) && (
        <p role='alert' className='text-danger-text'>
          {error}
        </p>
      )}

      {renderRotatedToken(newToken, handleNewTokenDone)}

      {renderSourceDetails(source, toggleActive)}

      <DangerZone
        busy={rotationBusy}
        rotating={rotating}
        onRotateStart={handleRotateStart}
        onRotateCancel={handleRotateCancel}
        onRotateConfirm={handleRotateConfirm}
        onRevoke={asyncEventHandler(revoke)}
      />
    </section>
  )
}
