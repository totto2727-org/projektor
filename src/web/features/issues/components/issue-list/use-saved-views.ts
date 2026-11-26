'use client'
import { Schema } from 'effect'
import { useMemo, useState, useSyncExternalStore } from 'react'
import type { Dispatch, SetStateAction } from 'react'

import {
  captureView,
  filtersMatch,
  parseSavedViews,
  removeView,
  upsertView,
  viewsStorageKey,
} from '@/features/issues/components/saved-views.ts'
import type { SavedView, SavedViewFilters } from '@/features/issues/components/saved-views.ts'
import { RequiredText, useIssueForm } from '@/features/issues/forms.ts'

interface SavedViews {
  activeViewName: string | undefined
  applyView: (view: SavedView) => void
  deleteView: (name: string) => void
  doSaveView: () => Promise<void>
  saveViewName: string
  savedViews: SavedView[]
  setSaveViewName: Dispatch<SetStateAction<string>>
  setShowSaveInput: Dispatch<SetStateAction<boolean>>
  showSaveInput: boolean
}

const emptyViews: SavedView[] = []
const serverViews = (): SavedView[] => emptyViews

interface ViewStore {
  snapshot: () => SavedView[]
  subscribe: (notify: () => void) => () => void
  persist: (updated: SavedView[]) => void
}

const createViewStore = (storageKey: string): ViewStore => {
  const state: { views: SavedView[]; listener?: () => void } = { views: emptyViews }
  return {
    snapshot: (): SavedView[] => state.views,
    subscribe: (notify: () => void) => {
      state.listener = notify
      try {
        state.views = parseSavedViews(sessionStorage.getItem(storageKey))
      } catch {
        // Storage is optional. Keep the in-memory views when access is denied.
      }
      notify()
      return () => {
        state.listener = undefined
      }
    },
    persist: (updated: SavedView[]): void => {
      state.views = updated
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(updated))
      } catch {
        // The controls still work in memory.
      }
      state.listener?.()
    },
  }
}

const SavedViewNameSchema = Schema.Struct({ name: RequiredText })

/**
 * Named entity-bearing filters remain per-tab and scoped to the authenticated identity.
 *
 * @param {string} filterProject Project key used to select stored views.
 * @param {SavedViewFilters} currentFilters Active filters to compare with or save as a view.
 * @param {(filters: SavedViewFilters) => void} onApply Applies a saved view to the issue filters.
 * @param {string} workspaceSlug Workspace that owns the views.
 * @param {string} userId Authenticated user used to scope the storage key.
 * @returns {SavedViews} Visible views and controls to name, apply or remove them.
 */
export const useSavedViews = function useSavedViews(
  filterProject: string,
  currentFilters: SavedViewFilters,
  onApply: (filters: SavedViewFilters) => void,
  workspaceSlug: string,
  userId: string,
): SavedViews {
  const storageKey = viewsStorageKey(`${userId}:${workspaceSlug}:${filterProject}`)
  const store = useMemo(() => createViewStore(storageKey), [storageKey])
  const savedViews = useSyncExternalStore(store.subscribe, store.snapshot, serverViews)
  const [selection, setSelection] = useState<{ storageKey: string; name: string }>()
  const activeViewName = selection?.name
  const [showSaveInput, setShowSaveInput] = useState(false)
  const nameForm = useIssueForm({ name: '' }, SavedViewNameSchema)
  const [saveViewName, setSaveViewName] = nameForm.field('name')
  if (selection) {
    const active = savedViews.find((view) => view.name === selection.name)
    if (selection.storageKey !== storageKey || !active || !filtersMatch(currentFilters, active.filters)) {
      setSelection(undefined)
    }
  }
  const doSaveView = async function doSaveView(): Promise<void> {
    if (!(await nameForm.validate())) {
      return
    }
    const name = saveViewName.trim()
    store.persist(upsertView(savedViews, captureView(name, currentFilters)))
    setSelection({ storageKey, name })
    setSaveViewName('')
    setShowSaveInput(false)
  }
  const deleteView = function deleteView(name: string): void {
    store.persist(removeView(savedViews, name))
    if (activeViewName === name) {
      setSelection(undefined)
    }
  }
  const applyView = function applyView(view: SavedView): void {
    onApply(view.filters)
    setSelection({ storageKey, name: view.name })
  }
  return {
    savedViews,
    activeViewName,
    showSaveInput,
    setShowSaveInput,
    saveViewName,
    setSaveViewName,
    doSaveView,
    deleteView,
    applyView,
  }
}
