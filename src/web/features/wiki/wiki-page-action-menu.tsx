'use client'

import { Array } from 'effect'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { JSX } from 'react'

import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { Popover } from '@/components/ui/popover.tsx'

import { duplicateWikiPage } from './actions.ts'
import { navigateFeature } from './navigation.ts'
import { wikiHref } from './wiki-href.ts'
import { useWikiSeed } from './wiki-seed-context.ts'
import { useIsMobileViewport } from './wiki-sidebar-drawer.ts'

const PAGE_MENU_VERTICAL_GAP_PX = 4
const PAGE_MENU_MIN_RIGHT_PX = 8
const MENU_NEXT_ITEM_OFFSET = 1
const MENU_PREVIOUS_ITEM_OFFSET = -1

/*
 * PROJ-664: on mobile the [+ Child page]/[Move]/[Delete] buttons that used to
 * sit inline (326px, shrink-0, no scrolling ancestor) pushed scrollWidth past
 * the viewport and crushed the title. Below 640px only Edit stays inline;
 * the rest move behind this menu. Mirrors AccountMenu's trigger+Popover shape.
 */
const useDuplicateWikiPage = function useDuplicateWikiPage(): { duplicate: () => void; duplicating: boolean } {
  const seed = useWikiSeed()
  const [duplicating, setDuplicating] = useState(false)
  const duplicatePage = useCallback(async (): Promise<void> => {
    if (!seed.page || duplicating) {
      return
    }
    setDuplicating(true)
    try {
      const copy = unwrapResult(await duplicateWikiPage({ workspaceSlug: seed.workspaceSlug, slug: seed.page.slug }))
      navigateFeature(wikiHref(seed, `/wiki/${encodeURIComponent(copy.slug)}`))
    } catch (error) {
      // oxlint-disable-next-line no-alert -- Show the duplication failure before re-enabling the duplicate action.
      globalThis.alert(`Could not duplicate page: ${globalThis.String(error)}`)
    }
    setDuplicating(false)
  }, [seed, duplicating])
  const duplicate = useCallback((): void => {
    void duplicatePage()
  }, [duplicatePage])
  return { duplicate, duplicating }
}

const usePageActionMenu = (): {
  open: boolean
  pos: { top: number; right: number } | undefined
  rootRef: React.RefObject<HTMLDivElement | null>
  triggerRef: React.RefObject<HTMLButtonElement | null>
  popoverRef: React.RefObject<HTMLDivElement | null>
  menuId: string
  openMenu: () => void
  closeMenu: () => void
  closeToTrigger: () => void
} => {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; right: number }>()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  const isInside = useCallback(
    (node: Node) => rootRef.current?.contains(node) === true || popoverRef.current?.contains(node) === true,
    [],
  )

  const openMenu = useCallback((): void => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect) {
      setPos({
        top: rect.bottom + PAGE_MENU_VERTICAL_GAP_PX,
        right: Math.max(PAGE_MENU_MIN_RIGHT_PX, globalThis.innerWidth - rect.right),
      })
    }
    setOpen(true)
  }, [])

  const menuItems = useCallback(
    (): HTMLElement[] =>
      globalThis.Array.from(popoverRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []),
    [],
  )

  const closeToTrigger = useCallback(() => {
    setOpen(false)
    triggerRef.current?.focus()
  }, [])

  /*
   * PROJ-806: a menu that opens without moving focus into itself, or that doesn't
   * support arrow keys, forces a screen reader or keyboard user to tab through the
   * rest of the page to reach it. Focus moves to the first item on open; ArrowUp/
   * ArrowDown cycle between items (wrapping), matching the standard menu pattern. The
   * items are tabindex=-1 (arrows move between them, not Tab), and Tab or Escape close
   * the menu back to its trigger — the menu is portalled to <body>, so letting Tab run
   * on would jump to wherever the portal sits in the document, not the next control
   * after ⋯.
   */
  useEffect((): (() => void) | undefined => {
    if (!open) {
      return undefined
    }
    menuItems()[0]?.focus()
    const onPointerDown = function onPointerDown(event: MouseEvent): void {
      if (!(event.target instanceof Node) || !isInside(event.target)) {
        setOpen(false)
      }
    }
    const onKeyDown = function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        closeToTrigger()
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        return
      }
      const items = menuItems()
      if (Array.isArrayEmpty(items)) {
        return
      }
      event.preventDefault()
      const { activeElement } = document
      const currentIndex = items.findIndex((item) => item.isSameNode(activeElement))
      const delta = event.key === 'ArrowDown' ? MENU_NEXT_ITEM_OFFSET : MENU_PREVIOUS_ITEM_OFFSET
      const nextIndex = (currentIndex + delta + items.length) % items.length
      items[nextIndex]?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, menuItems, isInside, closeToTrigger])

  const closeMenu = useCallback((): void => {
    setOpen(false)
  }, [])
  return { open, pos, rootRef, triggerRef, popoverRef, menuId, openMenu, closeMenu, closeToTrigger }
}

const renderPageActionItems = ({
  onChild,
  onMove,
  onDuplicate,
  onDelete,
  duplicating,
}: {
  onChild: () => void
  onMove: () => void
  onDuplicate: () => void
  onDelete: () => void
  duplicating: boolean
}): JSX.Element => (
  <>
    <button type='button' role='menuitem' tabIndex={-1} className='page-action-menu-item' onClick={onChild}>
      + Child page
    </button>
    <button type='button' role='menuitem' tabIndex={-1} className='page-action-menu-item' onClick={onMove}>
      Move
    </button>
    <button
      type='button'
      role='menuitem'
      tabIndex={-1}
      className='page-action-menu-item'
      disabled={duplicating}
      onClick={onDuplicate}
    >
      Duplicate
    </button>
    <button
      type='button'
      role='menuitem'
      tabIndex={-1}
      className='page-action-menu-item page-action-menu-item-danger'
      onClick={onDelete}
    >
      Delete
    </button>
  </>
)

const PageActionOverflowMenu = ({
  pageId,
  onStartCreateChild,
  onStartMove,
  onDelete,
}: {
  pageId: string
  onStartCreateChild: (pageId: string) => void
  onStartMove: () => void
  onDelete: () => void
}): JSX.Element => {
  const { duplicate, duplicating } = useDuplicateWikiPage()
  const { open, pos, rootRef, triggerRef, popoverRef, menuId, openMenu, closeMenu, closeToTrigger } =
    usePageActionMenu()

  // Refocus before the selected action can move focus to its next destination.
  const onChild = useCallback(() => {
    closeToTrigger()
    onStartCreateChild(pageId)
  }, [closeToTrigger, onStartCreateChild, pageId])
  const onMove = useCallback(() => {
    closeToTrigger()
    onStartMove()
  }, [closeToTrigger, onStartMove])
  const onDuplicate = useCallback(() => {
    closeToTrigger()
    duplicate()
  }, [closeToTrigger, duplicate])
  const onDeleteAndClose = useCallback(() => {
    closeToTrigger()
    onDelete()
  }, [closeToTrigger, onDelete])
  const toggleMenu = useCallback(() => {
    if (open) {
      closeMenu()
    } else {
      openMenu()
    }
  }, [open, closeMenu, openMenu])

  return (
    <div className='relative' ref={rootRef}>
      <button
        ref={triggerRef}
        type='button'
        className='btn btn-outline btn-sm'
        aria-haspopup='menu'
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label='More page actions'
        onClick={toggleMenu}
      >
        ⋯
      </button>
      {open && pos && (
        <Popover
          id={menuId}
          role='menu'
          ariaLabel='More page actions'
          strategy='portal-fixed'
          elementRef={popoverRef}
          position={pos}
        >
          {renderPageActionItems({
            onChild,
            onMove,
            onDuplicate,
            onDelete: onDeleteAndClose,
            duplicating,
          })}
        </Popover>
      )}
    </div>
  )
}

const renderDesktopPageActions = ({
  editButton,
  onCreateChild,
  onStartMove,
  onDelete,
  duplicate,
  duplicating,
}: {
  editButton: JSX.Element
  onCreateChild: () => void
  onStartMove: () => void
  onDelete: () => void
  duplicate: () => void
  duplicating: boolean
}): JSX.Element => (
  <>
    <Button variant='outline' size='sm' onClick={onCreateChild}>
      + Child page
    </Button>
    <Button variant='outline' size='sm' onClick={onStartMove}>
      Move
    </Button>
    {editButton}
    <Button variant='outline' size='sm' disabled={duplicating} onClick={duplicate}>
      Duplicate
    </Button>
    <Button variant='danger' onClick={onDelete}>
      Delete
    </Button>
  </>
)

const renderEditingPageActions = (onSave: () => void, onCancelEdit: () => void, saving: boolean): JSX.Element => (
  <>
    <Button variant='primary' onClick={onSave} disabled={saving}>
      {saving ? 'Saving…' : 'Save'}
    </Button>
    <Button variant='outline' onClick={onCancelEdit} disabled={saving}>
      Cancel
    </Button>
  </>
)

export const PageHeader = ({
  editing,
  pageId,
  title,
  editTitle,
  onEditTitleChange,
  saving,
  onSave,
  onCancelEdit,
  onStartEdit,
  onStartCreateChild,
  onStartMove,
  onDelete,
  isPublicViewer,
}: {
  editing: boolean
  pageId: string
  title: string
  editTitle: string
  onEditTitleChange: (value: string) => void
  saving: boolean
  onSave: () => void
  onCancelEdit: () => void
  onStartEdit: () => void
  onStartCreateChild: (pageId: string) => void
  onStartMove: () => void
  onDelete: () => void
  isPublicViewer: boolean
}): JSX.Element => {
  const isMobile = useIsMobileViewport()
  const { duplicate, duplicating } = useDuplicateWikiPage()
  const onCreateChild = useCallback((): void => {
    onStartCreateChild(pageId)
  }, [onStartCreateChild, pageId])
  const onTitleChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      onEditTitleChange(event.target.value)
    },
    [onEditTitleChange],
  )

  const editButton = (
    <Button variant='outline' onClick={onStartEdit}>
      Edit
    </Button>
  )

  const renderMobilePageActions = (): JSX.Element => (
    <>
      {editButton}
      <PageActionOverflowMenu
        pageId={pageId}
        onStartCreateChild={onStartCreateChild}
        onStartMove={onStartMove}
        onDelete={onDelete}
      />
    </>
  )

  const renderBrowsingActions = isMobile
    ? renderMobilePageActions
    : () =>
        renderDesktopPageActions({
          editButton,
          onCreateChild,
          onStartMove,
          onDelete,
          duplicate,
          duplicating,
        })

  return (
    <header className='wiki-page-header flex items-start justify-between gap-4 mb-1'>
      {editing ? (
        <input
          id='wiki-title'
          type='text'
          value={editTitle}
          onChange={onTitleChange}
          aria-label='Page title'
          className='flex-1 px-3 py-2 border border-border rounded text-sm bg-bg text-text-base box-border text-2xl font-bold'
        />
      ) : (
        <h1 className='m-0 text-[1.75rem] font-bold text-text-base'>{title}</h1>
      )}

      {!isPublicViewer && (
        <div className='flex gap-2 shrink-0 max-sm:shrink'>
          {editing ? renderEditingPageActions(onSave, onCancelEdit, saving) : renderBrowsingActions()}
        </div>
      )}
    </header>
  )
}
