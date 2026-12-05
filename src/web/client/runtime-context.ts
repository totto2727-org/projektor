'use client'

import { Cause } from 'effect'
import { createContext, useContext } from 'react'

import type { RequestScope } from '#core/web/scope.ts'

export type RuntimeContext = Readonly<{
  scope: RequestScope | null
  /** Serializable URL supplied by the current Effront Page. */
  url: string
}>

export const Runtime = createContext<RuntimeContext | undefined>(undefined)

export const useRuntime = function useRuntime(): RuntimeContext {
  const runtime = useContext(Runtime)
  if (!runtime) {
    throw new Cause.NoSuchElementError('A route RuntimeProvider is required.')
  }
  return runtime
}
