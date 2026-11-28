'use client'

import { PanelLeftIcon } from 'lucide-react'
import * as React from 'react'

import { Button } from '@/components/generated/button'
import { Input } from '@/components/generated/input'
import { Separator } from '@/components/generated/separator'
import { cn } from '@/lib/utils'

import { useSidebar } from './sidebar-context.ts'

export const SidebarTrigger = ({
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button>): React.JSX.Element => {
  const { toggleSidebar } = useSidebar()
  const handleClick = React.useCallback<NonNullable<typeof onClick>>(
    (event) => {
      onClick?.(event)
      toggleSidebar()
    },
    [onClick, toggleSidebar],
  )

  return (
    <Button
      data-sidebar='trigger'
      data-slot='sidebar-trigger'
      variant='ghost'
      size='icon-sm'
      // oxlint-disable-next-line react/forbid-component-props -- Merge caller button styling with the SidebarTrigger icon and interaction classes.
      className={cn(className)}
      onClick={handleClick}
      // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward the caller's element attributes, accessibility props and handlers through Button.
      {...props}
    >
      <PanelLeftIcon />
      <span className='sr-only'>Toggle Sidebar</span>
    </Button>
  )
}

export const SidebarRail = ({ className, ...props }: React.ComponentProps<'button'>): React.JSX.Element => {
  const { toggleSidebar } = useSidebar()

  return (
    // oxlint-disable-next-line react/button-has-type -- Preserve native automatic activation for caller-supplied command buttons inside forms.
    <button
      data-sidebar='rail'
      data-slot='sidebar-rail'
      aria-label='Toggle Sidebar'
      tabIndex={-1}
      onClick={toggleSidebar}
      title='Toggle Sidebar'
      className={cn(
        'absolute inset-y-0 z-20 hidden w-4 transition-all ease-linear group-data-[side=left]:-right-4 group-data-[side=right]:left-0 after:absolute after:inset-y-0 after:start-1/2 after:w-[2px] hover:after:bg-sidebar-border sm:flex ltr:-translate-x-1/2 rtl:-translate-x-1/2',
        'in-data-[side=left]:cursor-w-resize in-data-[side=right]:cursor-e-resize',
        '[[data-side=left][data-state=collapsed]_&]:cursor-e-resize [[data-side=right][data-state=collapsed]_&]:cursor-w-resize',
        'group-data-[collapsible=offcanvas]:translate-x-0 group-data-[collapsible=offcanvas]:after:left-full hover:group-data-[collapsible=offcanvas]:bg-sidebar',
        '[[data-side=left][data-collapsible=offcanvas]_&]:-right-2',
        '[[data-side=right][data-collapsible=offcanvas]_&]:-left-2',
        className,
      )}
      // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native button attributes and events.
      {...props}
    />
  )
}

export const SidebarInset = ({ className, ...props }: React.ComponentProps<'main'>): React.JSX.Element => (
  <main
    data-slot='sidebar-inset'
    className={cn(
      'relative flex w-full flex-1 flex-col bg-background md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2',
      className,
    )}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native main attributes and events.
    {...props}
  />
)

export const SidebarInput = ({ className, ...props }: React.ComponentProps<typeof Input>): React.JSX.Element => (
  <Input
    data-slot='sidebar-input'
    data-sidebar='input'
    // oxlint-disable-next-line react/forbid-component-props -- Retain the SidebarInput dimensions while accepting caller styling.
    className={cn('h-8 w-full bg-background shadow-none', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward the caller's element attributes, accessibility props and handlers through Input.
    {...props}
  />
)

export const SidebarHeader = ({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element => (
  <div
    data-slot='sidebar-header'
    data-sidebar='header'
    className={cn('flex flex-col gap-2 p-2', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
    {...props}
  />
)

export const SidebarFooter = ({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element => (
  <div
    data-slot='sidebar-footer'
    data-sidebar='footer'
    className={cn('flex flex-col gap-2 p-2', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
    {...props}
  />
)

export const SidebarSeparator = ({
  className,
  ...props
}: React.ComponentProps<typeof Separator>): React.JSX.Element => (
  <Separator
    data-slot='sidebar-separator'
    data-sidebar='separator'
    // oxlint-disable-next-line react/forbid-component-props -- Keep the generated SidebarSeparator border token while accepting caller styling.
    className={cn('mx-2 w-auto bg-sidebar-border', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward the caller's element attributes, accessibility props and handlers through Separator.
    {...props}
  />
)

export const SidebarContent = ({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element => (
  <div
    data-slot='sidebar-content'
    data-sidebar='content'
    className={cn(
      'no-scrollbar flex min-h-0 flex-1 flex-col gap-0 overflow-auto group-data-[collapsible=icon]:overflow-hidden',
      className,
    )}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
    {...props}
  />
)

export const SidebarGroup = ({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element => (
  <div
    data-slot='sidebar-group'
    data-sidebar='group'
    className={cn('relative flex w-full min-w-0 flex-col p-2', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
    {...props}
  />
)
