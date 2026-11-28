// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Function } from 'effect'
import { useCallback, useMemo, useState } from 'react'
import type { JSX } from 'react'
import { describe, afterEach, expect, test, vi } from 'vite-plus/test'

import { CreateIssueModal } from './create-issue-modal.tsx'

vi.mock(import('@/features/issues/components/lazy-markdown-editor.tsx'), () => ({
  IssueMarkdownEditor: () => <textarea aria-label='Description' />,
}))

const EMPTY_PROJECTS: Parameters<typeof CreateIssueModal>[0]['projects'] = []
const EMPTY_TYPES: Parameters<typeof CreateIssueModal>[0]['taskTypes'] = []
const EMPTY_STATUSES: Parameters<typeof CreateIssueModal>[0]['statuses'] = []

const CreateHarness = (): JSX.Element => {
  const [open, setOpen] = useState(false)
  const openDialog = useCallback((): void => {
    setOpen(true)
  }, [])
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [priority, setPriority] = useState('medium')
  const [project, setProject] = useState('project')
  const [type, setType] = useState('')
  const [status, setStatus] = useState('')
  const modal = useMemo(
    () => ({
      workspaceSlug: undefined,
      createTitle: title,
      setCreateTitle: setTitle,
      createBody: body,
      setCreateBody: setBody,
      createPriority: priority,
      setCreatePriority: setPriority,
      createProjectId: project,
      setCreateProjectId: setProject,
      createTypeId: type,
      setCreateTypeId: setType,
      createStatusId: status,
      setCreateStatusId: setStatus,
      createError: undefined,
      submittingCreate: false,
      createValid: true,
      submitCreate: Function.constVoid,
      setShowCreateModal: setOpen,
    }),
    [body, priority, project, status, title, type],
  )
  return (
    <>
      <button type='button' onClick={openDialog}>
        New issue
      </button>
      {open && (
        <CreateIssueModal modal={modal} projects={EMPTY_PROJECTS} taskTypes={EMPTY_TYPES} statuses={EMPTY_STATUSES} />
      )}
    </>
  )
}

describe('covers create issue dialog', () => {
  afterEach(cleanup)

  test('keeps priority options interactive inside the dialog and dismisses with Escape', async () => {
    expect.hasAssertions()
    render(<CreateHarness />)
    const trigger = screen.getByRole('button', { name: 'New issue' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Create new issue' })
    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true)
    })
    const guards = document.querySelectorAll<HTMLElement>('[data-base-ui-focus-guard][data-type="inside"]')
    guards.item(guards.length - 1).focus()
    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true)
    })
    fireEvent.click(screen.getByRole('combobox', { name: 'Select priority' }))
    const option = await screen.findByRole('option', { name: 'high' })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Select priority' }).textContent).toContain('high')
    })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger)
    })
  })
})
