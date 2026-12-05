import { Array, Number } from 'effect'

export const nextTabIdForKey = function nextTabIdForKey<TabId extends string>(
  tabs: Array.NonEmptyReadonlyArray<TabId>,
  active: TabId,
  key: string,
): TabId | undefined {
  const index = tabs.indexOf(active)
  if (key === 'ArrowRight') {
    return tabs[Number.increment(index) % tabs.length]
  }
  if (key === 'ArrowLeft') {
    return tabs[(Number.decrement(index) + tabs.length) % tabs.length]
  }
  if (key === 'Home') {
    return tabs[0]
  }
  if (key === 'End') {
    return Array.lastNonEmpty(tabs)
  }
  return undefined
}
