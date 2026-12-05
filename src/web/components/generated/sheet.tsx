'use client'

import { Dialog as SheetPrimitive } from '@base-ui/react/dialog'
import { XIcon } from 'lucide-react'
import * as React from 'react'

import { Button } from '@/components/generated/button'
// Projektor customization: route class merging through the configured app utility alias.
// Generated shadcn 4.21.1 base-nova behavior and styling are otherwise unchanged.
import { cn } from '@/lib/utils'

// oxlint-disable-next-line react/forbid-component-props -- Button forwards positioning classes to the sheet close control.
const closeIconButton = <Button variant='ghost' className='absolute top-3 right-3' size='icon-sm' />

export const Sheet = ({ ...props }: SheetPrimitive.Root.Props): React.JSX.Element => (
  // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve controlled state, lifecycle callbacks and children on the Base UI Root.
  <SheetPrimitive.Root data-slot='sheet' {...props} />
)

export const SheetTrigger = ({ ...props }: SheetPrimitive.Trigger.Props): React.JSX.Element => (
  // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's render, event and accessibility props on the Base UI Trigger.
  <SheetPrimitive.Trigger data-slot='sheet-trigger' {...props} />
)

export const SheetClose = ({ ...props }: SheetPrimitive.Close.Props): React.JSX.Element => (
  // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's render, event and accessibility props on the Base UI Close.
  <SheetPrimitive.Close data-slot='sheet-close' {...props} />
)

const SheetPortal = ({ ...props }: SheetPrimitive.Portal.Props): React.JSX.Element => (
  // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the Base UI Portal container option and children.
  <SheetPrimitive.Portal data-slot='sheet-portal' {...props} />
)

const SheetOverlay = ({ className, ...props }: SheetPrimitive.Backdrop.Props): React.JSX.Element => (
  <SheetPrimitive.Backdrop
    data-slot='sheet-overlay'
    // oxlint-disable-next-line react/forbid-component-props -- Base UI Dialog Backdrop applies these classes to its own rendered element.
    className={cn(
      'fixed inset-0 z-50 bg-black/10 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs',
      className,
    )}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve caller attributes and event handlers on the Base UI Backdrop.
    {...props}
  />
)

const renderSheetCloseButton = (): React.JSX.Element => (
  <SheetPrimitive.Close data-slot='sheet-close' render={closeIconButton}>
    <XIcon />
    <span className='sr-only'>Close</span>
  </SheetPrimitive.Close>
)

export const SheetContent = ({
  className,
  children,
  side = 'right',
  showCloseButton = true,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: 'top' | 'right' | 'bottom' | 'left'
  showCloseButton?: boolean
}): React.JSX.Element => (
  <SheetPortal>
    <SheetOverlay />
    <SheetPrimitive.Popup
      data-slot='sheet-content'
      data-side={side}
      // oxlint-disable-next-line react/forbid-component-props -- Base UI Dialog Popup applies these classes to its own rendered element.
      className={cn(
        'fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg transition duration-200 ease-in-out data-ending-style:opacity-0 data-starting-style:opacity-0 data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=bottom]:data-ending-style:translate-y-[2.5rem] data-[side=bottom]:data-starting-style:translate-y-[2.5rem] data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=left]:data-ending-style:translate-x-[-2.5rem] data-[side=left]:data-starting-style:translate-x-[-2.5rem] data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=right]:data-ending-style:translate-x-[2.5rem] data-[side=right]:data-starting-style:translate-x-[2.5rem] data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=top]:data-ending-style:translate-y-[-2.5rem] data-[side=top]:data-starting-style:translate-y-[-2.5rem] data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm',
        className,
      )}
      // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's focus, event and accessibility props on the Base UI Popup.
      {...props}
    >
      {children}
      {showCloseButton && renderSheetCloseButton()}
    </SheetPrimitive.Popup>
  </SheetPortal>
)

export const SheetHeader = ({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element => (
  // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
  <div data-slot='sheet-header' className={cn('flex flex-col gap-0.5 p-4', className)} {...props} />
)

export const SheetFooter = ({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element => (
  // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
  <div data-slot='sheet-footer' className={cn('mt-auto flex flex-col gap-2 p-4', className)} {...props} />
)

export const SheetTitle = ({ className, ...props }: SheetPrimitive.Title.Props): React.JSX.Element => (
  <SheetPrimitive.Title
    data-slot='sheet-title'
    // oxlint-disable-next-line react/forbid-component-props -- Base UI Dialog Title applies these classes to its own rendered element.
    className={cn('font-heading text-base font-medium text-foreground', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve caller attributes and event handlers on the Base UI Title.
    {...props}
  />
)

export const SheetDescription = ({ className, ...props }: SheetPrimitive.Description.Props): React.JSX.Element => (
  <SheetPrimitive.Description
    data-slot='sheet-description'
    // oxlint-disable-next-line react/forbid-component-props -- Base UI Dialog Description applies these classes to its own rendered element.
    className={cn('text-sm text-muted-foreground', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve caller attributes and event handlers on the Base UI Description.
    {...props}
  />
)
