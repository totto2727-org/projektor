'use client'

import { useMemo } from 'react'
import type { JSX, ReactNode } from 'react'

import { ViewErrorBoundary } from '@/components/view-error-boundary.tsx'

import { Runtime } from './runtime-context.ts'
import type { RuntimeContext } from './runtime-context.ts'

/**
 * Display-only request context. Effront owns navigation, refresh and history.
 *
 * @param {RuntimeContext & { children: ReactNode }} props The view content and its server-supplied scope and URL.
 * @returns {JSX.Element} The display context and its error boundary for the current URL.
 */
export const RuntimeProvider = ({ children, scope, url }: RuntimeContext & { children: ReactNode }): JSX.Element => {
  const runtime = useMemo(() => ({ scope, url }), [scope, url])
  return (
    <Runtime.Provider value={runtime}>
      <ViewErrorBoundary key={url}>{children}</ViewErrorBoundary>
    </Runtime.Provider>
  )
}
