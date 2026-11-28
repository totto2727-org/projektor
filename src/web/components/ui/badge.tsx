'use client'

import type { JSX, CSSProperties, ReactNode } from 'react'

import { Badge as PrimitiveBadge } from '@/components/generated/badge.tsx'

export interface BadgeProps {
  class?: string
  className?: string
  style?: CSSProperties
  children: ReactNode
}
/**
 * Priority and status colour remain caller-supplied through style.
 *
 * @param {BadgeProps} props The badge content, classes, and optional inline color.
 * @returns {JSX.Element} The outlined Base UI badge.
 */
export const Badge = ({ class: legacyClass, className, style, children }: BadgeProps): JSX.Element => (
  <PrimitiveBadge
    variant='outline'
    // oxlint-disable-next-line react/forbid-component-props -- Keep the badge class and caller overrides on the generated badge slot.
    className={['badge', legacyClass, className].filter(Boolean).join(' ')}
    // oxlint-disable-next-line react/forbid-component-props -- Priority and status colors are supplied per badge and applied to its visible slot.
    style={style}
  >
    {children}
  </PrimitiveBadge>
)
