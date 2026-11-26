'use client'

import { createContext, useContext, useMemo } from 'react'
import type { JSX, ReactNode } from 'react'

import { ViewErrorBoundary } from '@/components/view-error-boundary.tsx'
import type { RequestScope } from '@/server/request-context.ts'

export { scopedHref } from '@/urls.ts'

export type RuntimeContext = Readonly<{
  scope: RequestScope | null
  /** Serializable URL supplied by the current Effront Page. */
  url: string
}>

const Runtime = createContext<RuntimeContext | null>(null)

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

export const useRuntime = function useRuntime(): RuntimeContext {
  const runtime = useContext(Runtime)
  if (!runtime) {
    throw new Error('A route RuntimeProvider is required.')
  }
  return runtime
}
