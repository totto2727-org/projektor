'use client'

import { Popover as PopoverPrimitive } from '@base-ui/react/popover'
import { Data } from 'effect'
import { useMemo } from 'react'
import type { JSX, CSSProperties, ReactNode, Ref } from 'react'

import { Popover as PrimitivePopover } from '@/components/generated/popover.tsx'

/**
 * Compatibility entry point backed by the framework portal, not app portal logic.
 *
 * @param {{ into: HTMLElement; vnode: ReactNode }} props The destination element and the content to render there.
 * @returns {JSX.Element} An open Base UI popover portal for the supplied content.
 */
export const Portal = ({ into, vnode }: { into: HTMLElement; vnode: ReactNode }): JSX.Element => (
  <PrimitivePopover open>
    <PopoverPrimitive.Portal container={into}>{vnode}</PopoverPrimitive.Portal>
  </PrimitivePopover>
)
export interface PopoverProps {
  id?: string
  role?: 'dialog' | 'menu' | 'listbox'
  ariaLabel?: string
  ariaModal?: boolean
  elementRef?: Ref<HTMLDivElement>
  class?: string
  className?: string
  strategy: 'anchored' | 'portal-fixed'
  position?: { top: number; left?: number; right?: number; width?: number }
  children: ReactNode
}

class MissingPopoverPosition extends Data.TaggedError('MissingPopoverPosition')<Readonly<{ message: string }>> {}

const anchoredStyle: CSSProperties = { position: 'static', transform: 'none', visibility: 'visible' }

const renderFixedPopover = (popup: JSX.Element): JSX.Element => (
  <PopoverPrimitive.Portal>{popup}</PopoverPrimitive.Portal>
)

/**
 * Existing callers control visibility and supply coordinates, so no trigger is invented.
 * Base UI owns the popup and portal. The generated root shares the same context.
 * Generated PopoverContent cannot forward positioner anchors, so use its Base UI popup
 * directly for this compatibility-only coordinate surface, without modifying generation.
 *
 * @param {PopoverProps} props The popup content, accessibility metadata, and positioning strategy.
 * @returns {JSX.Element} The popover positioned according to the chosen strategy.
 */
export const Popover = ({
  id,
  role = 'dialog',
  ariaLabel,
  ariaModal,
  elementRef,
  class: legacyClass,
  className,
  strategy,
  position,
  children,
}: PopoverProps): JSX.Element => {
  const positionerStyle = useMemo((): CSSProperties => {
    if (strategy === 'anchored') {
      return anchoredStyle
    }
    if (!position) {
      throw new MissingPopoverPosition({ message: "Popover: `position` is required when strategy is 'portal-fixed'" })
    }
    return {
      position: 'fixed',
      top: position.top,
      left: position.left,
      right: position.right,
      minWidth: position.width,
      transform: 'none',
      visibility: 'visible',
      zIndex: 50,
    }
  }, [position, strategy])
  const popup = (
    <PopoverPrimitive.Positioner
      // oxlint-disable-next-line react/forbid-component-props -- Base UI positions the portal through its positioner, which needs the supplied viewport coordinates.
      style={positionerStyle}
    >
      <PopoverPrimitive.Popup
        id={id}
        ref={elementRef}
        role={role}
        aria-label={ariaLabel}
        aria-modal={role === 'dialog' ? ariaModal : undefined}
        initialFocus={false}
        finalFocus={false}
        // oxlint-disable-next-line react/forbid-component-props -- The Base UI popup owns the surface background, ring and caller classes inside the positioner.
        className={[
          'popover rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10',
          legacyClass,
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {children}
      </PopoverPrimitive.Popup>
    </PopoverPrimitive.Positioner>
  )
  return (
    <PrimitivePopover open modal={ariaModal ?? false}>
      {strategy === 'portal-fixed' ? renderFixedPopover(popup) : popup}
    </PrimitivePopover>
  )
}
