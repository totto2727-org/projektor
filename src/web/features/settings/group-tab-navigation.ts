import type { Array } from 'effect'

import { nextTabIdForKey } from '@/tab-navigation.ts'

export type Tab = 'groups' | 'members'

export const nextTabId = function nextTabId(
  tabs: Array.NonEmptyReadonlyArray<Tab>,
  active: Tab,
  key: string,
): Tab | undefined {
  return nextTabIdForKey(tabs, active, key)
}
