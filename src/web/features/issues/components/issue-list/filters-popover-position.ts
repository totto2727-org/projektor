/*
 * PROJ-588: opened low on a phone, this fixed-position panel had no viewport clamping —
 * the date-range fields and "Clear all" could fall below the viewport with nothing to
 * scroll to reach them. Same flip/clamp/scroll shape as Select.tsx's computeMenuPosition,
 * tuned for this panel's own width and content height rather than a listbox row.
 */
// 16rem, matches the inline minWidth below
const POPOVER_WIDTH = 256
const POPOVER_GAP = 4
const POPOVER_MARGIN = 8
const POPOVER_MIN_HEIGHT = 160
const POPOVER_MAX_HEIGHT = 420

export interface FiltersPopoverPos {
  top: number
  left: number
  maxHeight: number
}

export const computeFiltersPopoverPosition = function computeFiltersPopoverPosition(rect: DOMRect): FiltersPopoverPos {
  const left = Math.max(POPOVER_MARGIN, Math.min(rect.left, window.innerWidth - POPOVER_WIDTH - POPOVER_MARGIN))
  const below = window.innerHeight - rect.bottom - POPOVER_GAP - POPOVER_MARGIN
  const above = rect.top - POPOVER_GAP - POPOVER_MARGIN
  const flip = below < POPOVER_MIN_HEIGHT && above > below
  const space = flip ? above : below
  const maxHeight = Math.max(POPOVER_MIN_HEIGHT, Math.min(POPOVER_MAX_HEIGHT, space))
  const top = flip ? Math.max(POPOVER_MARGIN, rect.top - POPOVER_GAP - maxHeight) : rect.bottom + POPOVER_GAP
  return { top, left, maxHeight }
}
