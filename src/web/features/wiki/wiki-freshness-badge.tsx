'use client'

import type { JSX } from 'react'

/*
 * PROJ-489 (R7): computed/derived at read time, never stored — null when the page has
 * no verify_interval/status frontmatter signal at all.
 */
export interface WikiFreshness {
  state: 'fresh' | 'stale' | 'unverified'
  staleSince: number | null
}

/*
 * PROJ-489 (R7): "fresh" renders nothing — only stale/unverified pages need a visual
 * nudge; a page with no freshness signal at all (`null`) also renders nothing (handled
 * by the caller, not this component).
 */
const WIKI_FRESHNESS_BADGE_STYLE: Partial<
  Record<WikiFreshness['state'], { style: { background: string; color: string }; label: string }>
> = {
  stale: { style: { background: 'var(--priority-high-bg)', color: 'var(--priority-high-text)' }, label: 'Stale' },
  unverified: {
    style: { background: 'var(--priority-low-bg)', color: 'var(--priority-low-text)' },
    label: 'Unverified',
  },
}

export const WikiFreshnessBadge = ({ state }: { state: WikiFreshness['state'] }): undefined | JSX.Element => {
  const badge = WIKI_FRESHNESS_BADGE_STYLE[state]
  if (!badge) {
    return undefined
  }
  return (
    <span
      className='inline-flex items-center px-2 py-[0.1rem] rounded-full text-[0.72rem] font-semibold uppercase tracking-wide'
      style={badge.style}
    >
      {badge.label}
    </span>
  )
}
