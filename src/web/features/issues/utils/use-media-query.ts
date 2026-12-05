'use client'
import { Function, Predicate } from 'effect'
import { useMemo, useSyncExternalStore } from 'react'

type MediaQueryResult = Pick<MediaQueryList, 'matches'> &
  Partial<Pick<MediaQueryList, 'addEventListener' | 'removeEventListener'>>

/**
 * An unevaluated query preserves both CSS-controlled layouts in SSR and the hydration snapshot.
 *
 * @param {string} query The media query observed by the browser.
 * @returns {boolean | undefined} The current match, or undefined before the browser has evaluated the query.
 */
export const useMediaQuery = function useMediaQuery(query: string): boolean | undefined {
  const store = useMemo(() => {
    const snapshot: { media?: MediaQueryResult } = {}
    return {
      subscribe: (notify: () => void) => {
        const media: MediaQueryResult = Predicate.isFunction(globalThis.matchMedia)
          ? globalThis.matchMedia(query)
          : { matches: false }
        snapshot.media = media
        media.addEventListener?.('change', notify)
        return () => media.removeEventListener?.('change', notify)
      },
      matches: (): boolean | undefined => snapshot.media?.matches,
    }
  }, [query])
  return useSyncExternalStore(store.subscribe, store.matches, Function.constUndefined)
}
