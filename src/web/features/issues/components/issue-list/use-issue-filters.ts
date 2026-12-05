'use client'
import { Schema } from 'effect'
import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'

import type { SortKey } from '@/features/issues/components/board-utils.ts'
import type { SavedViewFilters } from '@/features/issues/components/saved-views.ts'
import { Text, useIssueForm } from '@/features/issues/forms.ts'

import type { DateField } from './filters-popover.tsx'
import { parseDateField, parseListParam, useFilterUrlNavigation } from './use-filter-url-sync.ts'

interface InitialIssueFilters {
  dateField: DateField
  dateFrom: string
  dateTo: string
  epic: string
  hideEpics: boolean
  priorities: string[]
  project: string
  sprintId: string
  statuses: string[]
}

type IssueFilters =
  Parameters<typeof useFilterUrlNavigation> extends [infer State, ...unknown[]]
    ? State & {
        applyFilters: (filters: SavedViewFilters) => void
        filtersBundle: SavedViewFilters
        handleHeaderClick: (key: SortKey) => void
        setFilterType: Dispatch<SetStateAction<string>>
        setSortBy: Dispatch<SetStateAction<SortKey>>
        setSortDir: Dispatch<SetStateAction<'asc' | 'desc'>>
        sortBy: SortKey
        sortDir: 'asc' | 'desc'
      }
    : never

const readInitialFilters = function readInitialFilters(search: string, projectKey: string): InitialIssueFilters {
  const params = new URLSearchParams(search)
  return {
    statuses: parseListParam(params.get('status')),
    priorities: parseListParam(params.get('priority')),
    project: projectKey,
    epic: params.get('epic') ?? '',
    sprintId: params.get('sprintId') ?? '',
    hideEpics: params.get('hideEpics') === '1',
    dateField: parseDateField(params.get('dateField')),
    dateFrom: params.get('dateFrom') ?? '',
    dateTo: params.get('dateTo') ?? '',
  }
}

const IssueFiltersSchema = Schema.Struct({
  filterStatuses: Schema.mutable(Schema.Array(Text)),
  filterPriorities: Schema.mutable(Schema.Array(Text)),
  filterProject: Text,
  filterType: Text,
  filterEpicId: Text,
  hideEpics: Schema.Boolean,
  filterDateField: Schema.Literals(['', 'completed', 'updated']),
  filterDateFrom: Text,
  filterDateTo: Text,
  filterSprintId: Text,
})

type IssueFilterForm = ReturnType<typeof useIssueForm<typeof IssueFiltersSchema.Type>>

const makeSavedViewFilterControls = function makeSavedViewFilterControls(
  filterForm: IssueFilterForm,
): Pick<IssueFilters, 'filtersBundle' | 'applyFilters'> {
  const { values, form } = filterForm
  const filtersBundle: SavedViewFilters = {
    statuses: values.filterStatuses,
    priorities: values.filterPriorities,
    project: values.filterProject,
    type: values.filterType,
    epicId: values.filterEpicId,
    sprintId: values.filterSprintId,
    hideEpics: values.hideEpics,
    dateField: values.filterDateField,
    dateFrom: values.filterDateFrom,
    dateTo: values.filterDateTo,
  }
  const applyFilters = function applyFilters(filters: SavedViewFilters): void {
    form.setFieldValue('filterStatuses', filters.statuses)
    form.setFieldValue('filterPriorities', filters.priorities)
    form.setFieldValue('filterProject', filters.project)
    form.setFieldValue('filterType', filters.type)
    form.setFieldValue('filterEpicId', filters.epicId)
    form.setFieldValue('filterSprintId', filters.sprintId)
    form.setFieldValue('hideEpics', filters.hideEpics)
    form.setFieldValue('filterDateField', parseDateField(filters.dateField))
    form.setFieldValue('filterDateFrom', filters.dateFrom)
    form.setFieldValue('filterDateTo', filters.dateTo)
  }
  return { filtersBundle, applyFilters }
}

type IssueSortState = Pick<IssueFilters, 'sortBy' | 'sortDir' | 'setSortBy' | 'setSortDir' | 'handleHeaderClick'>

const useIssueSort = function useIssueSort(): IssueSortState {
  const [sortBy, setSortBy] = useState<SortKey>('created_at')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const handleHeaderClick = function handleHeaderClick(key: SortKey): void {
    if (sortBy === key) {
      setSortDir((direction) => (direction === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortBy(key)
      setSortDir('asc')
    }
  }
  return { sortBy, setSortBy, sortDir, setSortDir, handleHeaderClick }
}

/**
 * Owns all issue-list filter/sort state, plus URL <-> state sync (PROJ-60/211/212).
 *
 * @param {string} [search] Canonical route query string used to seed the filter form.
 * @param {string} [projectKey] Selected project key from the route data.
 * @param {Readonly<Array<{ key: string; id: string }>>} [projects] Project keys and IDs used for navigation.
 * @returns {IssueFilters} Editable filters, sort state and saved-view controls.
 */
export const useIssueFilters = function useIssueFilters(
  search = '',
  projectKey = '',
  projects: Readonly<{ key: string; id: string }[]> = [],
): IssueFilters {
  // Server route DTOs seed filters deterministically for SSR and first hydration.
  // Only explicit field edits trigger canonical navigation.
  const initial = readInitialFilters(search, projectKey)
  const filterForm = useIssueForm(
    {
      filterStatuses: initial.statuses,
      filterPriorities: initial.priorities,
      filterProject: initial.project,
      filterType: new URLSearchParams(search).get('type') ?? '',
      filterEpicId: initial.epic,
      hideEpics: initial.hideEpics,
      filterDateField: initial.dateField,
      filterDateFrom: initial.dateFrom,
      filterDateTo: initial.dateTo,
      filterSprintId: initial.sprintId,
    },
    IssueFiltersSchema,
  )
  const savedViewControls = makeSavedViewFilterControls(filterForm)
  const sortState = useIssueSort()
  const [filterStatuses, setFilterStatuses] = filterForm.field('filterStatuses')
  const [filterPriorities, setFilterPriorities] = filterForm.field('filterPriorities')
  const [filterProject, setFilterProject] = filterForm.field('filterProject')
  const [filterType, setFilterType] = filterForm.field('filterType')
  const [filterEpicId, setFilterEpicId] = filterForm.field('filterEpicId')
  const [hideEpics, setHideEpics] = filterForm.field('hideEpics')
  const [filterDateField, setFilterDateField] = filterForm.field('filterDateField')
  const [filterDateFrom, setFilterDateFrom] = filterForm.field('filterDateFrom')
  const [filterDateTo, setFilterDateTo] = filterForm.field('filterDateTo')
  const [filterSprintId, setFilterSprintId] = filterForm.field('filterSprintId')
  useFilterUrlNavigation(
    {
      filterDateField,
      filterDateFrom,
      filterDateTo,
      filterEpicId,
      filterPriorities,
      filterProject,
      filterSprintId,
      filterStatuses,
      filterType,
      hideEpics,
      setFilterDateField,
      setFilterDateFrom,
      setFilterDateTo,
      setFilterEpicId,
      setFilterPriorities,
      setFilterProject,
      setFilterSprintId,
      setFilterStatuses,
      setHideEpics,
    },
    search,
    projects,
  )

  return {
    filterStatuses,
    setFilterStatuses,
    filterPriorities,
    setFilterPriorities,
    filterProject,
    setFilterProject,
    filterType,
    setFilterType,
    filterEpicId,
    setFilterEpicId,
    hideEpics,
    setHideEpics,
    filterDateField,
    setFilterDateField,
    filterDateFrom,
    setFilterDateFrom,
    filterDateTo,
    setFilterDateTo,
    filterSprintId,
    setFilterSprintId,
    ...sortState,
    ...savedViewControls,
  }
}
