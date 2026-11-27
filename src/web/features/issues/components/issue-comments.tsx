'use client'

import { Array, Predicate, Schema, String } from 'effect'
import { useEffect, useRef, useState } from 'react'
import type { JSX, SubmitEvent } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { MarkdownPreview } from '@/components/markdown/markdown-preview.tsx'
import { Button } from '@/components/ui/button.tsx'
import { addComment, deleteComment, editComment } from '@/features/issues/actions.ts'
import { CommentText, useIssueForm } from '@/features/issues/forms.ts'
import { clearDraft, draftKey, loadDraft, saveDraft } from '@/features/issues/utils/drafts.ts'
import { useUnsavedUnloadGuard } from '@/features/issues/utils/use-unsaved-unload-guard.ts'

import type { Comment } from './issue-detail-helpers.ts'
import { formatDate, relativeTime } from './issue-detail-helpers.ts'
import { SectionDivider } from './issue-detail-ui.tsx'

const INITIAL_DRAFT_REVISION = 0

const CommentItem = ({
  comment,
  isEditing,
  editBody,
  editError,
  saving,
  canModify,
  onStartEdit,
  onCancelEdit,
  onChangeBody,
  onSave,
  onDelete,
}: {
  comment: Comment
  isEditing: boolean
  editBody: string
  editError: string | undefined
  saving: boolean
  canModify: boolean
  onStartEdit: () => void
  onCancelEdit: () => void
  onChangeBody: (body: string) => void
  onSave: () => void
  onDelete: () => void
}): JSX.Element => {
  const renderCommentActions = (): JSX.Element => (
    <div className='flex items-center gap-2'>
      <span className='text-xs text-text-muted' title={formatDate(comment.created_at)}>
        {relativeTime(comment.created_at)}
      </span>
      {canModify && !isEditing && (
        <>
          <Button onClick={onStartEdit} variant='outline' size='sm'>
            Edit
          </Button>
          <Button onClick={onDelete} size='sm' className='bg-transparent border border-danger-text text-danger-text'>
            Delete
          </Button>
        </>
      )}
    </div>
  )
  const renderCommentEditActions = (): JSX.Element => (
    <div className='flex gap-2'>
      <Button onClick={onSave} disabled={saving} variant='primary'>
        {saving ? 'Saving…' : 'Save'}
      </Button>
      <Button onClick={onCancelEdit} disabled={saving} variant='outline'>
        Cancel
      </Button>
    </div>
  )
  return (
    <div className='px-4 py-3 border border-border rounded-lg mb-3 bg-surface shadow-elevation-sm'>
      <div className='flex justify-between mb-[0.375rem]'>
        <span className='font-semibold text-sm text-text-base'>{comment.author_name || comment.author_email}</span>
        {renderCommentActions()}
      </div>
      {isEditing ? (
        <div>
          {isNonEmptyText(editError) && (
            <p role='alert' className='text-danger-text mb-2 text-sm'>
              {editError}
            </p>
          )}
          <textarea
            value={editBody}
            onInput={(event) => {
              onChangeBody(event.currentTarget.value)
            }}
            rows={4}
            className='w-full px-3 py-2 border border-border rounded text-sm resize-y box-border mb-2 bg-bg text-text-base'
          />
          {renderCommentEditActions()}
        </div>
      ) : (
        <MarkdownPreview content={comment.body} initial={comment.renderedBody} className='break-words' />
      )}
    </div>
  )
}

const CommentFormSchema = Schema.Struct({ body: CommentText })

interface CommentEditing {
  editingCommentId: string | undefined
  editCommentBody: string
  setEditCommentBody: (value: string) => void
  savingComment: boolean
  editCommentError: string | undefined
  startEditComment: (comment: Comment) => void
  cancelEditComment: () => void
  saveEditComment: (commentId: string) => Promise<void>
  doDeleteComment: (commentId: string) => Promise<void>
}

const useCommentEditing = function useCommentEditing(
  issueId: string,
  workspaceSlug: string | undefined,
): CommentEditing {
  const [editingCommentId, setEditingCommentId] = useState<string>()
  const editForm = useIssueForm({ body: '' }, CommentFormSchema)
  const [editCommentBody, setEditCommentBody] = editForm.field('body')
  const [savingComment, setSavingComment] = useState(false)
  const [editCommentError, setEditCommentError] = useState<string>()
  const commentRevision = useRef(INITIAL_DRAFT_REVISION)
  const [originalCommentBody, setOriginalCommentBody] = useState('')
  useUnsavedUnloadGuard(Predicate.isNotNullish(editingCommentId) && editCommentBody !== originalCommentBody)

  const startEditComment = function startEditComment(comment: Comment): void {
    commentRevision.current += 1
    setOriginalCommentBody(comment.body)
    setEditingCommentId(comment.id)
    setEditCommentBody(comment.body)
    setEditCommentError(undefined)
  }

  const cancelEditComment = function cancelEditComment(): void {
    setEditingCommentId(undefined)
    setEditCommentError(undefined)
  }

  const updateEditComment = function updateEditComment(value: string): void {
    commentRevision.current += 1
    setEditCommentBody(value)
  }

  const saveEditComment = async function saveEditComment(commentId: string): Promise<void> {
    const revision = commentRevision.current
    const submittedBody = editCommentBody
    if (!(await editForm.validate())) {
      setEditCommentError('Enter a comment.')
      return
    }
    setSavingComment(true)
    setEditCommentError(undefined)
    try {
      unwrapResult(await editComment({ workspaceSlug, issueId, commentId, body: submittedBody }))
      if (commentRevision.current === revision) {
        setEditingCommentId(undefined)
      }
    } catch (caughtError) {
      setEditCommentError(`Save failed: ${globalThis.String(caughtError)}`)
    }
    setSavingComment(false)
  }

  const doDeleteComment = async function doDeleteComment(commentId: string): Promise<void> {
    // oxlint-disable-next-line no-alert -- Let the author cancel before sending the comment deletion request.
    if (!globalThis.confirm('Delete this comment?')) {
      return
    }
    try {
      unwrapResult(await deleteComment({ workspaceSlug, issueId, commentId }))
    } catch {
      // Non-fatal
    }
  }

  return {
    editingCommentId,
    editCommentBody,
    setEditCommentBody: updateEditComment,
    savingComment,
    editCommentError,
    startEditComment,
    cancelEditComment,
    saveEditComment,
    doDeleteComment,
  }
}

interface NewCommentForm {
  newComment: string
  setNewComment: (value: string) => void
  postingComment: boolean
  commentError: string | undefined
  submitComment: (event: SubmitEvent<HTMLFormElement>) => Promise<void>
}

const useNewCommentForm = function useNewCommentForm(
  issueId: string,
  workspaceSlug: string | undefined,
  currentUserId: string | null,
): NewCommentForm {
  const commentForm = useIssueForm({ body: '' }, CommentFormSchema)
  const [newComment, setNewComment] = commentForm.field('body')
  const newCommentRevision = useRef(INITIAL_DRAFT_REVISION)
  const [postingComment, setPostingComment] = useState(false)
  const [commentError, setCommentError] = useState<string>()
  useUnsavedUnloadGuard(String.isNonEmpty(newComment.trim()))
  const key = draftKey(workspaceSlug, `${currentUserId ?? '-'}:${issueId}`, 'comment')

  /*
   * Restore any unsent comment. Keyed on issueId so switching issues picks up that
   * issue's own draft rather than carrying text across.
   */
  useEffect(() => {
    setNewComment(loadDraft(key) ?? '')
  }, [key, setNewComment])

  const updateComment = function updateComment(value: string): void {
    newCommentRevision.current += 1
    setNewComment(value)
    saveDraft(key, value)
  }

  const submitComment = async function submitComment(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const revision = newCommentRevision.current
    const submittedBody = newComment.trim()
    if (!(await commentForm.validate())) {
      setCommentError('Enter a comment.')
      return
    }
    setPostingComment(true)
    setCommentError(undefined)
    try {
      unwrapResult(await addComment({ workspaceSlug, issueId, body: submittedBody }))
      if (newCommentRevision.current === revision) {
        clearDraft(key)
        setNewComment('')
      }
    } catch (caughtError) {
      setCommentError(`Failed to post comment: ${globalThis.String(caughtError)}`)
    }
    setPostingComment(false)
  }

  return { newComment, setNewComment: updateComment, postingComment, commentError, submitComment }
}

export const CommentsSection = ({
  issueId,
  workspaceSlug,
  comments,
  currentUserId,
}: {
  issueId: string
  workspaceSlug?: string
  comments: Readonly<Comment[]>
  currentUserId: string | null
}): JSX.Element => {
  const {
    editingCommentId,
    editCommentBody,
    setEditCommentBody,
    savingComment,
    editCommentError,
    startEditComment,
    cancelEditComment,
    saveEditComment,
    doDeleteComment,
  } = useCommentEditing(issueId, workspaceSlug)

  const { newComment, setNewComment, postingComment, commentError, submitComment } = useNewCommentForm(
    issueId,
    workspaceSlug,
    currentUserId,
  )

  return (
    <section>
      <SectionDivider title={`Comments${Array.isReadonlyArrayNonEmpty(comments) ? ` (${comments.length})` : ''}`} />

      {Array.isReadonlyArrayEmpty(comments) ? (
        <p className='text-text-muted mb-4'>No comments yet.</p>
      ) : (
        <div className='mb-6'>
          {comments.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              isEditing={editingCommentId === comment.id}
              editBody={editCommentBody}
              editError={editCommentError}
              saving={savingComment}
              canModify={
                !(Predicate.isNullish(currentUserId) || String.isEmpty(currentUserId)) &&
                comment.author_id === currentUserId
              }
              onStartEdit={() => {
                startEditComment(comment)
              }}
              onCancelEdit={cancelEditComment}
              onChangeBody={setEditCommentBody}
              onSave={() => {
                void saveEditComment(comment.id)
              }}
              onDelete={() => {
                void doDeleteComment(comment.id)
              }}
            />
          ))}
        </div>
      )}

      <form onSubmit={asyncEventHandler(submitComment)}>
        {isNonEmptyText(commentError) && (
          <p role='alert' className='text-danger-text mb-2 text-sm'>
            {commentError}
          </p>
        )}
        <textarea
          value={newComment}
          onInput={(event) => {
            setNewComment(event.currentTarget.value)
          }}
          placeholder='Add a comment…'
          rows={4}
          /* Text-base (16px) on phones: below 16px iOS Safari zooms the viewport
           * when the field takes focus. sm:text-sm keeps desktop as it was. */
          className={
            'w-full px-3 py-2 border border-border rounded text-base sm:text-sm ' +
            'resize-y box-border mb-2 bg-bg text-text-base'
          }
        />
        <Button
          type='submit'
          disabled={postingComment || !newComment.trim()}
          variant='primary'
          className='max-sm:w-full min-h-[44px]'
        >
          {postingComment ? 'Posting…' : 'Comment'}
        </Button>
      </form>
    </section>
  )
}
