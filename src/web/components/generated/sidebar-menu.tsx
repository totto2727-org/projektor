'use client'

import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva } from 'class-variance-authority'
import type { VariantProps } from 'class-variance-authority'
import { Predicate, String } from 'effect'
import * as React from 'react'

import { Skeleton } from '@/components/generated/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/generated/tooltip'
import { cn } from '@/lib/utils'

import { useSidebar } from './sidebar-context.ts'

type SidebarCustomStyle = React.CSSProperties & {
  '--skeleton-width'?: string
}

const createSidebarSkeletonStyle = (width: string): SidebarCustomStyle => ({ '--skeleton-width': width })

export const SidebarGroupLabel = function SidebarGroupLabel({
  className,
  render,
  ...props
}: useRender.ComponentProps<'div'> & React.ComponentProps<'div'>): React.ReactElement {
  return useRender({
    defaultTagName: 'div',
    props: mergeProps<'div'>(
      {
        className: cn(
          'flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium text-sidebar-foreground/70 ring-sidebar-ring outline-hidden transition-[margin,opacity] duration-200 ease-linear group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:opacity-0 focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0',
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: 'sidebar-group-label',
      sidebar: 'group-label',
    },
  })
}

export const SidebarGroupAction = function SidebarGroupAction({
  className,
  render,
  ...props
}: useRender.ComponentProps<'button'> & React.ComponentProps<'button'>): React.ReactElement {
  return useRender({
    defaultTagName: 'button',
    props: mergeProps<'button'>(
      {
        className: cn(
          'absolute top-3.5 right-3 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground ring-sidebar-ring outline-hidden transition-transform group-data-[collapsible=icon]:hidden after:absolute after:-inset-2 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 md:after:hidden [&>svg]:size-4 [&>svg]:shrink-0',
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: 'sidebar-group-action',
      sidebar: 'group-action',
    },
  })
}

export const SidebarGroupContent = ({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element => (
  <div
    data-slot='sidebar-group-content'
    data-sidebar='group-content'
    className={cn('w-full text-sm', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
    {...props}
  />
)

export const SidebarMenu = ({ className, ...props }: React.ComponentProps<'ul'>): React.JSX.Element => (
  <ul
    data-slot='sidebar-menu'
    data-sidebar='menu'
    className={cn('flex w-full min-w-0 flex-col gap-0', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native ul attributes and events.
    {...props}
  />
)

export const SidebarMenuItem = ({ className, ...props }: React.ComponentProps<'li'>): React.JSX.Element => (
  <li
    data-slot='sidebar-menu-item'
    data-sidebar='menu-item'
    className={cn('group/menu-item relative', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native li attributes and events.
    {...props}
  />
)

const sidebarMenuButtonVariants = cva(
  'peer/menu-button group/menu-button flex w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm ring-sidebar-ring outline-hidden transition-[width,height,padding] group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-open:hover:bg-sidebar-accent data-open:hover:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&>span:last-child]:truncate',
  {
    variants: {
      variant: {
        default: 'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
        outline:
          'bg-background shadow-[0_0_0_1px_var(--sidebar-border)] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground hover:shadow-[0_0_0_1px_var(--sidebar-accent)]',
      },
      size: {
        default: 'h-8 text-sm',
        sm: 'h-7 text-xs',
        lg: 'h-12 text-sm group-data-[collapsible=icon]:p-0!',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export const SidebarMenuButton = ({
  render,
  isActive = false,
  variant = 'default',
  size = 'default',
  tooltip,
  className,
  ...props
}: useRender.ComponentProps<'button'> &
  React.ComponentProps<'button'> & {
    isActive?: boolean
    tooltip?: string | React.ComponentProps<typeof TooltipContent>
  } & VariantProps<typeof sidebarMenuButtonVariants>): React.JSX.Element => {
  const { isMobile, state } = useSidebar()
  const hasTooltip =
    Predicate.isNotNullish(tooltip) && (Predicate.isString(tooltip) ? String.isNonEmpty(tooltip) : true)
  const buttonClassName = cn(sidebarMenuButtonVariants({ variant, size }), className)
  // Keep Base UI's prop composition and render layering while keeping the class computation readable.
  const buttonProps = mergeProps<'button'>({ className: buttonClassName }, props)
  const comp = useRender({
    defaultTagName: 'button',
    props: buttonProps,
    render: hasTooltip ? <TooltipTrigger render={render} /> : render,
    state: {
      slot: 'sidebar-menu-button',
      sidebar: 'menu-button',
      size,
      active: isActive,
    },
  })

  if (!hasTooltip) {
    return comp
  }

  const content = Predicate.isString(tooltip) ? { children: tooltip } : tooltip

  return (
    <Tooltip>
      {comp}
      {/* oxlint-disable-next-line react/jsx-props-no-spreading -- Keep the caller's TooltipContent placement, visibility and attributes after the sidebar defaults. */}
      <TooltipContent side='right' align='center' hidden={state !== 'collapsed' || isMobile} {...content} />
    </Tooltip>
  )
}

export const SidebarMenuAction = function SidebarMenuAction({
  className,
  render,
  showOnHover = false,
  ...props
}: useRender.ComponentProps<'button'> &
  React.ComponentProps<'button'> & {
    showOnHover?: boolean
  }): React.ReactElement {
  return useRender({
    defaultTagName: 'button',
    props: mergeProps<'button'>(
      {
        className: cn(
          'absolute top-1.5 right-1 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground ring-sidebar-ring outline-hidden transition-transform group-data-[collapsible=icon]:hidden peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-2.5 peer-data-[size=sm]/menu-button:top-1 after:absolute after:-inset-2 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 md:after:hidden [&>svg]:size-4 [&>svg]:shrink-0',
          showOnHover &&
            'group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 peer-data-active/menu-button:text-sidebar-accent-foreground aria-expanded:opacity-100 md:opacity-0',
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: 'sidebar-menu-action',
      sidebar: 'menu-action',
    },
  })
}

export const SidebarMenuBadge = ({ className, ...props }: React.ComponentProps<'div'>): React.JSX.Element => (
  <div
    data-slot='sidebar-menu-badge'
    data-sidebar='menu-badge'
    className={cn(
      'pointer-events-none absolute right-1 flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-xs font-medium text-sidebar-foreground tabular-nums select-none group-data-[collapsible=icon]:hidden peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-2.5 peer-data-[size=sm]/menu-button:top-1 peer-data-active/menu-button:text-sidebar-accent-foreground',
      className,
    )}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
    {...props}
  />
)

export const SidebarMenuSkeleton = ({
  className,
  showIcon = false,
  ...props
}: React.ComponentProps<'div'> & {
  showIcon?: boolean
}): React.JSX.Element => {
  // Random width between 50 to 90%.
  // oxlint-disable-next-line react/hook-use-state -- Each mounted skeleton keeps its initial random width.
  const [width] = React.useState(() => `${Math.floor(Math.random() * 40) + 50}%`) // oxlint-disable-line eslint/no-magic-numbers -- Preserve the documented randomized 50-to-90% range.
  const skeletonStyle = React.useMemo(() => createSidebarSkeletonStyle(width), [width])

  return (
    <div
      data-slot='sidebar-menu-skeleton'
      data-sidebar='menu-skeleton'
      className={cn('flex h-8 items-center gap-2 rounded-md px-2', className)}
      // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
      {...props}
    >
      {showIcon && (
        <Skeleton
          // oxlint-disable-next-line react/forbid-component-props -- Keep the generated icon skeleton's fixed sidebar size.
          className='size-4 rounded-md'
          data-sidebar='menu-skeleton-icon'
        />
      )}
      <Skeleton
        // oxlint-disable-next-line react/forbid-component-props -- Keep the generated text skeleton's fixed height and flex behavior.
        className='h-4 max-w-(--skeleton-width) flex-1'
        data-sidebar='menu-skeleton-text'
        // oxlint-disable-next-line react/forbid-component-props -- Supply the generated skeleton's randomized CSS width variable.
        style={skeletonStyle}
      />
    </div>
  )
}

export const SidebarMenuSub = ({ className, ...props }: React.ComponentProps<'ul'>): React.JSX.Element => (
  <ul
    data-slot='sidebar-menu-sub'
    data-sidebar='menu-sub'
    className={cn(
      'mx-3.5 flex min-w-0 translate-x-px flex-col gap-1 border-l border-sidebar-border px-2.5 py-0.5 group-data-[collapsible=icon]:hidden',
      className,
    )}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native ul attributes and events.
    {...props}
  />
)

export const SidebarMenuSubItem = ({ className, ...props }: React.ComponentProps<'li'>): React.JSX.Element => (
  <li
    data-slot='sidebar-menu-sub-item'
    data-sidebar='menu-sub-item'
    className={cn('group/menu-sub-item relative', className)}
    // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native li attributes and events.
    {...props}
  />
)

export const SidebarMenuSubButton = function SidebarMenuSubButton({
  render,
  size = 'md',
  isActive = false,
  className,
  ...props
}: useRender.ComponentProps<'a'> &
  React.ComponentProps<'a'> & {
    size?: 'sm' | 'md'
    isActive?: boolean
  }): React.ReactElement {
  return useRender({
    defaultTagName: 'a',
    props: mergeProps<'a'>(
      {
        className: cn(
          'flex h-7 min-w-0 -translate-x-px items-center gap-2 overflow-hidden rounded-md px-2 text-sidebar-foreground ring-sidebar-ring outline-hidden group-data-[collapsible=icon]:hidden hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[size=md]:text-sm data-[size=sm]:text-xs data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-sidebar-accent-foreground',
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: 'sidebar-menu-sub-button',
      sidebar: 'menu-sub-button',
      size,
      active: isActive,
    },
  })
}
