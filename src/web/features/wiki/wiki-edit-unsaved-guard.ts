import { useEffect } from 'react'

import { useUnsavedUnloadGuard } from '@/features/issues/utils/use-unsaved-unload-guard.ts'

import type { NavigationWindow } from './wiki-page-reading.ts'

/*
 * PROJ-800: closing or reloading the tab mid-edit asks first when there are unsaved
 * changes — a debounced draft can't be flushed from an unloading page reliably.
 */
export const useUnsavedChangesGuard = function useUnsavedChangesGuard(dirty: boolean): void {
  useUnsavedUnloadGuard(dirty)
  useEffect((): (() => void) | undefined => {
    if (!dirty) {
      return undefined
    }
    const onNavigate = (event: NavigateEvent): void => {
      const destination = new URL(event.destination.url)
      if (
        destination.origin === globalThis.location.origin &&
        destination.pathname === globalThis.location.pathname &&
        destination.search === globalThis.location.search
      ) {
        return
      }
      if (
        event.cancelable &&
        // oxlint-disable-next-line no-alert -- Cancel dirty-page navigation synchronously while the navigate event is still cancelable.
        !globalThis.confirm('Leave this page with unsaved changes? Save your changes first to avoid losing them.')
      ) {
        event.preventDefault()
      }
    }
    const browserWindow: NavigationWindow = globalThis
    browserWindow.navigation?.addEventListener('navigate', onNavigate)
    return () => {
      browserWindow.navigation?.removeEventListener('navigate', onNavigate)
    }
  }, [dirty])
}
