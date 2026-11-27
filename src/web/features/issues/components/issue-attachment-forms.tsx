'use client'

import { query as serverQuery } from '@effront/core/query'
import { Array, Effect, Schema } from 'effect'
import { useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { AttachmentUpload } from '@/components/attachment-upload.tsx'
import { Button } from '@/components/ui/button.tsx'
import { searchWikiAttachments } from '@/features/issues/actions.ts'
import { Text, useIssueForm } from '@/features/issues/forms.ts'

const WIKI_ATTACHMENT_SEARCH_DELAY_MS = 250

const FileSelectionSchema = Schema.Struct({ filename: Text })

export const AttachmentUploadForm = ({
  issueId,
  workspaceSlug,
  onCancel,
}: {
  issueId: string
  workspaceSlug?: string
  onCancel: () => void
}): JSX.Element => {
  const selectionForm = useIssueForm({ filename: '' }, FileSelectionSchema)
  const [filename, setFilename] = selectionForm.field('filename')
  const renderUploadControls = (): JSX.Element => (
    <div className='flex flex-wrap gap-2 items-center max-sm:flex-col max-sm:items-stretch'>
      <label className='relative cursor-pointer max-sm:w-full'>
        <input
          type='file'
          name='file'
          required
          aria-label='Choose file'
          className='sr-only'
          onChange={(event) => {
            setFilename(event.currentTarget.files?.[0]?.name ?? '')
          }}
        />
        <Button
          as='span'
          variant='outline'
          size='sm'
          className='max-sm:w-full max-sm:min-h-[44px] truncate block text-center'
        >
          {filename || 'Choose file'}
        </Button>
      </label>
      <div className='flex gap-2 max-sm:w-full'>
        <Button type='submit' disabled={!filename} variant='primary' className='max-sm:flex-1 max-sm:min-h-[44px]'>
          Upload
        </Button>
        <Button type='button' onClick={onCancel} variant='outline' className='max-sm:flex-1 max-sm:min-h-[44px]'>
          Cancel
        </Button>
      </div>
    </div>
  )
  return (
    <AttachmentUpload workspaceSlug={workspaceSlug ?? ''} entityType='issue' entityId={issueId}>
      {renderUploadControls()}
    </AttachmentUpload>
  )
}

interface WikiSearchResult {
  id: string
  slug: string
  title: string
  project_id: string | null
}

const WikiSearchSchema = Schema.Struct({ query: Text })

const useWikiAttachmentSearch = function useWikiAttachmentSearch(
  query: string,
  workspaceSlug: string | undefined,
): { results: WikiSearchResult[]; searching: boolean; clearResults: () => void } {
  const [results, setResults] = useState<WikiSearchResult[]>([])
  const request = useMemo(() => ({ query, workspaceSlug }), [query, workspaceSlug])
  const [completed, setCompleted] = useState<typeof request>()
  const searching = Boolean(query.trim()) && completed !== request

  useEffect((): (() => void) | undefined => {
    if (!request.query.trim()) {
      return undefined
    }
    let cancelled = false
    const search = async (): Promise<void> => {
      try {
        const response = await Effect.runPromise(
          serverQuery(searchWikiAttachments)({ query: request.query.trim(), workspaceSlug: request.workspaceSlug }),
        )
        const data = unwrapResult(response)
        if (!cancelled) {
          setResults(globalThis.Array.isArray(data) ? data : [])
        }
      } catch {
        if (!cancelled) {
          setResults([])
        }
      }
      if (!cancelled) {
        setCompleted(request)
      }
    }
    const timer = setTimeout(asyncEventHandler(search), WIKI_ATTACHMENT_SEARCH_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [request])

  return {
    results,
    searching,
    clearResults: () => {
      setResults([])
    },
  }
}

export const WikiPageLinkForm = ({
  workspaceSlug,
  linking,
  linkError,
  setLinkError,
  onLink,
  onCancel,
}: {
  workspaceSlug?: string
  linking: boolean
  linkError: string | undefined
  setLinkError: (error: string | undefined) => void
  onLink: (wikiPageId: string) => void
  onCancel: () => void
}): JSX.Element => {
  const wikiSearchForm = useIssueForm({ query: '' }, WikiSearchSchema)
  const [query, setQuery] = wikiSearchForm.field('query')
  const { results, searching, clearResults } = useWikiAttachmentSearch(query, workspaceSlug)

  const renderWikiSearchResults = (): JSX.Element => (
    <ul className='list-none m-0 p-0 flex flex-col gap-1 max-h-56 overflow-y-auto'>
      {results.map((result) => (
        <li key={result.id}>
          <button
            type='button'
            disabled={linking}
            onClick={() => {
              onLink(result.id)
            }}
            className='w-full text-left px-[0.625rem] py-2 border border-border rounded text-sm
									bg-surface hover:bg-bg transition-colors min-h-[44px]'
          >
            {result.title}
          </button>
        </li>
      ))}
    </ul>
  )
  return (
    <div className='flex flex-col gap-2 max-w-sm max-sm:max-w-none'>
      <input
        type='text'
        value={query}
        onInput={(event) => {
          const { value } = event.currentTarget
          setQuery(value)
          if (!value.trim()) {
            clearResults()
          }
          setLinkError(undefined)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            onCancel()
          }
        }}
        placeholder='Search wiki pages…'
        aria-label='Search wiki pages'
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
        autoFocus
        disabled={linking}
        className='px-[0.625rem] py-[0.5rem] border border-border rounded text-sm bg-bg text-text-base min-h-[44px]'
      />
      {searching && <p className='text-xs text-text-muted m-0'>Searching…</p>}
      {Array.isArrayNonEmpty(results) && renderWikiSearchResults()}
      <div className='flex gap-2'>
        <Button
          onClick={onCancel}
          disabled={linking}
          variant='outline'
          size='sm'
          className='max-sm:flex-1 max-sm:min-h-[44px]'
        >
          Cancel
        </Button>
      </div>
      {isNonEmptyText(linkError) && (
        <span role='alert' className='text-[0.8rem] text-danger-text'>
          {linkError}
        </span>
      )}
    </div>
  )
}

export const UrlLinkForm = ({
  urlValue,
  setUrlValue,
  labelValue,
  setLabelValue,
  linkError,
  setLinkError,
  linking,
  onAdd,
  onCancel,
}: {
  urlValue: string
  setUrlValue: (url: string) => void
  labelValue: string
  setLabelValue: (label: string) => void
  linkError: string | undefined
  setLinkError: (error: string | undefined) => void
  linking: boolean
  onAdd: () => void
  onCancel: () => void
}): JSX.Element => (
  <div className='flex flex-wrap gap-2 items-start max-sm:flex-col'>
    <input
      type='url'
      value={urlValue}
      onInput={(event) => {
        setUrlValue(event.currentTarget.value)
        setLinkError(undefined)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          onAdd()
        }
        if (event.key === 'Escape') {
          onCancel()
        }
      }}
      placeholder='https://example.com/…'
      aria-label='Attachment URL'
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- Keyboard activation replaces the trigger with this field.
      autoFocus
      disabled={linking}
      className='px-[0.625rem] py-[0.375rem] border border-border rounded text-sm flex-1 min-w-[10rem]
					max-sm:w-full bg-bg text-text-base min-h-[44px]'
    />
    <input
      type='text'
      value={labelValue}
      onInput={(event) => {
        setLabelValue(event.currentTarget.value)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          onAdd()
        }
        if (event.key === 'Escape') {
          onCancel()
        }
      }}
      placeholder='Label (optional)'
      disabled={linking}
      className='px-[0.625rem] py-[0.375rem] border border-border rounded text-sm w-40
					max-sm:w-full bg-bg text-text-base min-h-[44px]'
    />
    <div className='flex gap-2 max-sm:w-full'>
      <Button
        onClick={onAdd}
        disabled={linking || !urlValue.trim()}
        variant='primary'
        className='max-sm:flex-1 max-sm:min-h-[44px]'
      >
        {linking ? 'Adding…' : 'Add'}
      </Button>
      <Button onClick={onCancel} disabled={linking} variant='outline' className='max-sm:flex-1 max-sm:min-h-[44px]'>
        Cancel
      </Button>
    </div>
    {isNonEmptyText(linkError) && (
      <span role='alert' className='text-[0.8rem] text-danger-text self-center'>
        {linkError}
      </span>
    )}
  </div>
)
