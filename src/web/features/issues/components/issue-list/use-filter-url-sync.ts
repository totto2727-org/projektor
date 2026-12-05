'use client'
import { String, Predicate } from 'effect'
import type { Dispatch, SetStateAction } from 'react'
import { useEffect, useRef } from 'react'

import { buildFilterUrlQueryString } from '@/features/issues/components/issue-list-helpers.ts'
import { navigateIssues } from '@/features/issues/utils/navigation.ts'

import type { DateField } from './filters-popover.tsx'

export const parseListParam = function parseListParam(listParameter: string | null): string[] {
  return Predicate.isNotNullish(listParameter) && String.isNonEmpty(listParameter)
    ? listParameter.split(',').filter(Boolean)
    : []
}

export const parseDateField = function parseDateField(dateField: string | null): DateField {
  return dateField === 'completed' || dateField === 'updated' ? dateField : ''
}

interface UrlSyncState {
  filterProject: string
  filterType: string
  filterStatuses: string[]
  setFilterStatuses: Dispatch<SetStateAction<string[]>>
  filterPriorities: string[]
  setFilterPriorities: Dispatch<SetStateAction<string[]>>
  setFilterProject: Dispatch<SetStateAction<string>>
  filterEpicId: string
  setFilterEpicId: Dispatch<SetStateAction<string>>
  filterSprintId: string
  setFilterSprintId: Dispatch<SetStateAction<string>>
  hideEpics: boolean
  setHideEpics: Dispatch<SetStateAction<boolean>>
  filterDateField: DateField
  setFilterDateField: Dispatch<SetStateAction<DateField>>
  filterDateFrom: string
  setFilterDateFrom: Dispatch<SetStateAction<string>>
  filterDateTo: string
  setFilterDateTo: Dispatch<SetStateAction<string>>
}

/**
 * Keeps the URL in sync with filter state (PROJ-60/211/212).
 *
 * @param {UrlSyncState} state The active issue filters and their state setters.
 * @param {string} search The current URL query string.
 * @param {Readonly<{ key: string; id: string }[]>} projects The project keys and IDs used to resolve project selectors.
 */
export const useFilterUrlNavigation = function useFilterUrlNavigation(
  state: UrlSyncState,
  search: string,
  projects: Readonly<{ key: string; id: string }[]> = [],
): void {
  const {
    filterStatuses,
    filterPriorities,
    filterEpicId,
    filterSprintId,
    hideEpics,
    filterDateField,
    filterDateFrom,
    filterDateTo,
  } = state

  /*
   * PROJ-862: initial state is read from the URL synchronously (useIssueFilters'
   * lazy initialisers), not in a mount effect — the effect ran after the first
   * render, so the first issues request went out with no filters at all.
   */

  // Sync filter state back to URL without page reload.
  const previous = useRef(
    JSON.stringify([
      state.filterProject,
      state.filterType,
      filterStatuses,
      filterPriorities,
      filterEpicId,
      filterSprintId,
      hideEpics,
      filterDateField,
      filterDateFrom,
      filterDateTo,
    ]),
  )
  useEffect(() => {
    const key = JSON.stringify([
      state.filterProject,
      state.filterType,
      filterStatuses,
      filterPriorities,
      filterEpicId,
      filterSprintId,
      hideEpics,
      filterDateField,
      filterDateFrom,
      filterDateTo,
    ])
    if (previous.current === key) {
      return
    }
    previous.current = key
    const qs = buildFilterUrlQueryString(search, {
      filterStatuses,
      filterPriorities,
      filterEpicId,
      filterSprintId,
      hideEpics,
      filterDateField,
      filterDateFrom,
      filterDateTo,
    })
    const params = new URLSearchParams(qs)
    params.delete('project')
    params.delete('cursor')
    const project = projects.find((entry) => entry.key === state.filterProject)
    if (project) {
      params.set('projectId', project.id)
    } else {
      params.delete('projectId')
    }
    if (state.filterType) {
      params.set('type', state.filterType)
    } else {
      params.delete('type')
    }
    navigateIssues(`${globalThis.location.pathname}?${params}`)
  }, [
    state.filterProject,
    state.filterType,
    search,
    projects,
    filterStatuses,
    filterPriorities,
    filterEpicId,
    filterSprintId,
    hideEpics,
    filterDateField,
    filterDateFrom,
    filterDateTo,
  ])
}
