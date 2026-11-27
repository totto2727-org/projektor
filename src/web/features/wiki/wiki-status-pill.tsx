'use client'

import type { CSSProperties, JSX } from 'react'

const WIKI_STATUS_PILL_STYLE: Record<string, CSSProperties> = {
  draft: { background: 'var(--priority-low-bg)', color: 'var(--priority-low-text)' },
  current: { background: 'var(--status-done-bg)', color: 'var(--status-done)' },
  stale: { background: 'var(--priority-high-bg)', color: 'var(--priority-high-text)' },
  deprecated: { background: 'var(--danger-bg)', color: 'var(--danger-text)' },
}

export const WikiStatusPill = ({ status }: { status: string }): JSX.Element => {
  const inheritedStatus = status in WIKI_STATUS_PILL_STYLE && !Object.hasOwn(WIKI_STATUS_PILL_STYLE, status)
  const style = inheritedStatus
    ? undefined
    : (WIKI_STATUS_PILL_STYLE[status] ?? WIKI_STATUS_PILL_STYLE.draft)
  return (
    <span
      className='inline-flex items-center px-2 py-[0.1rem] rounded-full text-[0.72rem] font-semibold uppercase tracking-wide'
      style={style}
    >
      {status}
    </span>
  )
}
