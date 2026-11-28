'use client'

import { String } from 'effect'
import { useCallback, useId, useMemo } from 'react'
import type { JSX } from 'react'

import type { RequestScope } from '#core/web/scope.ts'

import { Avatar, AvatarFallback } from './generated/avatar.tsx'
import { Button } from './generated/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './generated/dropdown-menu.tsx'
import { useSidebar } from './generated/sidebar-context.ts'

export type Theme = 'system' | 'light' | 'dark'
type Density = 'comfortable' | 'compact'
type SidebarPreference = 'expanded' | 'collapsed'
export interface Prefs {
  theme: Theme
  density: Density
  sidebar: SidebarPreference
}

// oxlint-disable-next-line react/forbid-component-props -- Button applies the account trigger's width and spacing to its visible slot.
const accountButton = <Button variant='ghost' className='max-w-full gap-2' />

const AVATAR_INITIALS_LENGTH = 2

const initials = function initials(name: string, email: string): string {
  const [first = '?', second] = (name.trim() || email).split(/\s+/u).filter(Boolean)
  return second ? `${first[0]}${second[0]}`.toUpperCase() : String.takeLeft(first, AVATAR_INITIALS_LENGTH).toUpperCase()
}

const Preferences = ({ prefs, update }: { prefs: Prefs; update: (patch: Partial<Prefs>) => void }): JSX.Element => {
  const { open, setOpen } = useSidebar()
  const changeDensity = useCallback(
    (value: unknown) => {
      update({ density: value === 'compact' ? 'compact' : 'comfortable' })
    },
    [update],
  )
  const changeSidebar = useCallback(
    (value: unknown) => {
      setOpen(value !== 'collapsed')
    },
    [setOpen],
  )
  const renderDensityPreference = (): JSX.Element => (
    <DropdownMenuRadioGroup value={prefs.density} onValueChange={changeDensity}>
      <DropdownMenuRadioItem value='comfortable'>Comfortable</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value='compact'>Compact</DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  )

  const renderSidebarPreference = (): JSX.Element => (
    <DropdownMenuRadioGroup value={open ? 'expanded' : 'collapsed'} onValueChange={changeSidebar}>
      <DropdownMenuRadioItem value='expanded'>Expanded</DropdownMenuRadioItem>
      <DropdownMenuRadioItem value='collapsed'>Collapsed</DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  )

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>Density</DropdownMenuLabel>
        {renderDensityPreference()}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>Sidebar</DropdownMenuLabel>
        {renderSidebarPreference()}
      </DropdownMenuGroup>
    </>
  )
}

const useSessionSubmit = (label: string): { formId: string; button: JSX.Element } => {
  const formId = useId()
  const button = useMemo(
    () => (
      <button type='submit' form={formId}>
        {label}
      </button>
    ),
    [formId, label],
  )
  return { formId, button }
}

export const AccountMenu = ({
  scope,
  returnTo,
  prefs,
  update,
}: {
  scope: RequestScope | null
  returnTo: string
  prefs: Prefs
  update: (patch: Partial<Prefs>) => void
}): JSX.Element => {
  const refresh = useSessionSubmit('Refresh session')
  const logout = useSessionSubmit('Log out')
  const user = scope?.user
  if (!user) {
    return (
      <form method='post' action='/auth/session'>
        <input type='hidden' name='action' value='login' />
        <input type='hidden' name='redirect_url' value={returnTo} />
        <Button type='submit' variant='ghost'>
          Log in
        </Button>
      </form>
    )
  }
  const renderAccountTrigger = (): JSX.Element => (
    <DropdownMenuTrigger aria-label={`Account: ${user.name || user.email}`} render={accountButton}>
      {/* oxlint-disable-next-line react/forbid-component-props -- Avatar applies its size to the rendered account image. */}
      <Avatar className='size-7'>
        <AvatarFallback>{initials(user.name, user.email)}</AvatarFallback>
      </Avatar>
      <span className='hidden max-w-48 truncate sm:inline'>{user.name || user.email}</span>
      <span aria-hidden='true'>▾</span>
    </DropdownMenuTrigger>
  )

  const renderAccountLabel = (): JSX.Element => (
    <DropdownMenuGroup>
      <DropdownMenuLabel>
        <span className='block truncate font-semibold'>{user.name}</span>
        <span className='block truncate font-normal'>{user.email}</span>
      </DropdownMenuLabel>
    </DropdownMenuGroup>
  )

  const renderAccountItems = (): JSX.Element => (
    // oxlint-disable-next-line react/forbid-component-props -- Menu content forwards the account popup width to its rendered slot.
    <DropdownMenuContent align='end' sideOffset={8} className='w-60'>
      {renderAccountLabel()}
      <DropdownMenuSeparator />
      <DropdownMenuItem nativeButton render={refresh.button} />
      <DropdownMenuItem nativeButton render={logout.button} />
      <Preferences prefs={prefs} update={update} />
    </DropdownMenuContent>
  )

  return (
    <>
      {/* Keep native auth forms outside the portalled menu so closing it cannot discard the form. */}
      <form hidden id={refresh.formId} method='post' action='/auth/session'>
        <input type='hidden' name='action' value='login' />
        <input type='hidden' name='redirect_url' value={returnTo} />
      </form>
      <form hidden id={logout.formId} method='post' action='/auth/session'>
        <input type='hidden' name='action' value='logout' />
      </form>
      <DropdownMenu>
        {renderAccountTrigger()}
        {renderAccountItems()}
      </DropdownMenu>
    </>
  )
}
