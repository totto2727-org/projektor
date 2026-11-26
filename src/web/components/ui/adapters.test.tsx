// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import type { JSX } from 'react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { appendToDocumentBody } from '@/client/dom.ts'

import { Badge } from './badge.tsx'
import { Button } from './button.tsx'
import { Card } from './card.tsx'
import { Dialog } from './dialog.tsx'
import { EmptyState } from './empty-state.tsx'
import { Field } from './field.tsx'
import { Input, Textarea } from './input.tsx'
import { Popover, Portal } from './popover.tsx'
import { Select } from './select.tsx'
import { Table, TableHead, TableBody, TableRow, TableHeaderCell, TableCell } from './table.tsx'

const emptyStateIcon = <span>Icon</span>
const emptyStateAction = <Button>Create</Button>
const portalContent = <span>Portaled content</span>

const renderTableAdapterHead = (): JSX.Element => (
  <TableHead>
    <TableRow>
      <TableHeaderCell>Name</TableHeaderCell>
    </TableRow>
  </TableHead>
)

const renderTableAdapterBody = (): JSX.Element => (
  <TableBody>
    <TableRow data-testid='row'>
      <TableCell muted>Issue</TableCell>
    </TableRow>
  </TableBody>
)

describe('generated UI compatibility adapters', () => {
  afterEach(cleanup)

  test('keeps button, native form, anchor and noninteractive span modes', () => {
    render(
      <>
        <Button class='old' className='new'>
          Default
        </Button>
        <Button type='submit' name='action' value='save'>
          Save
        </Button>
        <Button as='a' href='/issues?projectId=p' target='_blank'>
          Issues
        </Button>
        <Button as='span' variant='danger' size='sm'>
          Label
        </Button>
      </>,
    )
    const button = screen.getByRole('button', { name: 'Default' })
    expect(button.getAttribute('type')).toBe('button')
    expect(button.classList.contains('old')).toBe(true)
    expect(button.classList.contains('new')).toBe(true)
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('type')).toBe('submit')
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('name')).toBe('action')
    const link = screen.getByRole('link', { name: 'Issues' })
    expect(link.getAttribute('href')).toBe('/issues?projectId=p')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(screen.getByText('Label').tagName).toBe('SPAN')
    expect(screen.getByText('Label').hasAttribute('role')).toBe(false)
  })

  test('preserves labels, native input names, refs and help/error precedence', () => {
    const inputRef = createRef<HTMLInputElement>()
    const textRef = createRef<HTMLTextAreaElement>()
    render(
      <>
        <Field label='Name' htmlFor='name' required help='Helpful' hint='Fallback'>
          <Input id='name' name='name' inputRef={inputRef} class='old' className='new' defaultValue='Initial' />
        </Field>
        <Field label='Notes' htmlFor='notes' error='Required' help='Hidden'>
          <Textarea id='notes' name='notes' inputRef={textRef} />
        </Field>
      </>,
    )
    expect(screen.getByRole('textbox', { name: 'Name' })).toBe(inputRef.current)
    expect(inputRef.current?.name).toBe('name')
    expect(inputRef.current?.value).toBe('Initial')
    expect(inputRef.current?.classList.contains('old')).toBe(true)
    expect(inputRef.current?.classList.contains('new')).toBe(true)
    expect(screen.getByRole('textbox', { name: 'Notes' })).toBe(textRef.current)
    expect(screen.getByText('Helpful')).toBeInstanceOf(Element)
    expect(screen.queryByText('Fallback')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('Required')
    expect(screen.queryByText('Hidden')).toBeNull()
  })

  test('uses generated structural primitives and retains legacy table header alias', () => {
    render(
      <>
        <Badge style={{ color: 'red' }} class='old' className='new'>
          Priority
        </Badge>
        <Card as='a' href='/projects?id=p' interactive>
          Project
        </Card>
        <EmptyState title='No issues' description='Create one' icon={emptyStateIcon} action={emptyStateAction} />
        <Table class='old' className='new'>
          {renderTableAdapterHead()}
          {renderTableAdapterBody()}
        </Table>
      </>,
    )
    expect(screen.getByText('Priority').dataset.slot).toBe('badge')
    expect(screen.getByText('Priority').style.color).toBe('red')
    expect(screen.getByRole('link', { name: 'Project' }).querySelector('[data-slot="card"]')).toBeInstanceOf(Element)
    expect(screen.getByText('No issues').dataset.slot).toBe('empty-title')
    expect(screen.getByText('Create one')).toBeInstanceOf(Element)
    expect(screen.getByRole('button', { name: 'Create' })).toBeInstanceOf(Element)
    expect(screen.getByRole('columnheader').tagName).toBe('TH')
    expect(screen.getByRole('cell').classList.contains('font-mono')).toBe(true)
    expect(screen.getByRole('table').classList.contains('old')).toBe(true)
    expect(screen.getByRole('table').classList.contains('new')).toBe(true)
  })

  test('delegates controlled dialog close requests to Base UI', async () => {
    expect.hasAssertions()
    const onClose = vi.fn<() => void>()
    const { rerender } = render(
      <Dialog open={false} onClose={onClose} title='Edit issue'>
        <Input aria-label='Issue title' />
      </Dialog>,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(
      <Dialog open onClose={onClose} title='Edit issue' class='old' className='new'>
        <Input aria-label='Issue title' />
      </Dialog>,
    )
    const dialog = await screen.findByRole('dialog', { name: 'Edit issue' })
    expect(dialog.classList.contains('old')).toBe(true)
    expect(dialog.classList.contains('new')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
    onClose.mockClear()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce()
    })
  })

  test('maps old Select options to controlled string callbacks', async () => {
    expect.hasAssertions()
    const onChange = vi.fn<(value: string) => void>()
    const options = [
      { value: '', label: 'None' },
      { value: 'todo', label: 'To do' },
      { value: 'done', label: 'Done' },
    ]
    const { rerender } = render(<Select options={options} value='todo' onChange={onChange} ariaLabel='Status' />)
    const trigger = screen.getByRole('combobox', { name: 'Status' })
    expect(trigger.textContent).toContain('To do')
    fireEvent.click(trigger)
    const option = await screen.findByRole('option', { name: 'Done' })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith('done')
    })
    rerender(<Select options={options} value='done' onChange={onChange} ariaLabel='Status' disabled />)
    expect(screen.getByRole('combobox', { name: 'Status' }).textContent).toContain('Done')
    expect(screen.getByRole<HTMLButtonElement>('combobox', { name: 'Status' }).disabled).toBe(true)
  })

  test('supports legacy positioned popovers, refs and named framework Portal', async () => {
    const ref = createRef<HTMLDivElement>()
    const { container } = render(
      <Popover
        strategy='portal-fixed'
        position={{ top: 30, left: 20, width: 160 }}
        role='menu'
        ariaLabel='Actions'
        elementRef={ref}
        class='old'
        className='new'
      >
        <button type='button' role='menuitem'>
          Archive
        </button>
      </Popover>,
    )
    const menu = await screen.findByRole('menu', { name: 'Actions' })
    expect(menu).toBe(ref.current)
    expect(container.contains(menu)).toBe(false)
    expect(menu.classList.contains('old')).toBe(true)
    expect(menu.classList.contains('new')).toBe(true)
    expect(menu.parentElement?.style.top).toBe('30px')
    expect(menu.parentElement?.style.left).toBe('20px')
    cleanup()
    const host = document.createElement('div')
    appendToDocumentBody(host)
    render(<Portal into={host} vnode={portalContent} />)
    expect(host.textContent).toContain('Portaled content')
    cleanup()
    host.remove()
  })
})
