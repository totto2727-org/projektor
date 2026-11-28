'use client'
import { String, Array } from 'effect'
import { useMemo, useCallback } from 'react'
import type { ChangeEvent, ComponentProps, JSX, Dispatch, RefObject, SetStateAction } from 'react'

import { Button } from '@/components/ui/button.tsx'
import { Select } from '@/components/ui/select.tsx'
import type { SelectOption } from '@/components/ui/select.tsx'
import type { Issue, SortKey } from '@/features/issues/components/board-utils.ts'

import type { StatusFilterOption } from './derive.ts'
import { FiltersPopover } from './filters-popover.tsx'
import { SavedViewsControl } from './saved-views-control.tsx'
import { SearchBox } from './search-box.tsx'
import type { useIssueFilters } from './use-issue-filters.ts'
import type { useSavedViews } from './use-saved-views.ts'

interface FilterSelectsProps {
  filters: ReturnType<typeof useIssueFilters>
  uniqueProjects: Readonly<{ key: string; name: string }[]>
  sprints: { id: string; name: string; status: string }[]
  uniqueTypes: Readonly<{ key: string; name: string }[]>
  epics: Issue[]
}

const FilterSelects = ({
  filters: {
    filterProject,
    setFilterProject,
    setFilterSprintId,
    filterSprintId,
    filterType,
    setFilterType,
    filterEpicId,
    setFilterEpicId,
    hideEpics,
    setHideEpics,
  },
  uniqueProjects,
  sprints,
  uniqueTypes,
  epics,
}: FilterSelectsProps): JSX.Element => {
  const projectOptions = useMemo(
    () => [
      { label: 'All projects', value: '' },
      ...uniqueProjects.map(({ key, name }) => ({ label: name, value: key })),
    ],
    [uniqueProjects],
  )
  const sprintOptions = useMemo(
    () => [
      { label: 'All sprints', value: '' },
      ...sprints.map((sprint) => ({
        value: sprint.id,
        label: `${sprint.status === 'active' ? '● ' : ''}${sprint.name}`,
      })),
    ],
    [sprints],
  )
  const typeOptions = useMemo(
    () => [{ label: 'All types', value: '' }, ...uniqueTypes.map(({ key, name }) => ({ value: key, label: name }))],
    [uniqueTypes],
  )
  const epicOptions = useMemo(
    () => [
      { label: 'All epics', value: '' },
      { label: 'No epic', value: 'none' },
      ...epics.map((epic) => ({
        value: epic.id,
        label: `${String.isNonEmpty(epic.project_key ?? '') ? `${epic.project_key}-${epic.number}` : `#${epic.number}`} ${epic.title}`,
      })),
    ],
    [epics],
  )
  const changeProject = useCallback(
    (value: string): void => {
      setFilterProject(value)
      setFilterSprintId('')
    },
    [setFilterProject, setFilterSprintId],
  )
  const changeHideEpics = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      setHideEpics(event.target.checked)
    },
    [setHideEpics],
  )
  return (
    <>
      {Array.isReadonlyArrayNonEmpty(uniqueProjects) && (
        <Select ariaLabel='Filter by project' value={filterProject} onChange={changeProject} options={projectOptions} />
      )}

      {Array.isArrayNonEmpty(sprints) && (
        <Select
          ariaLabel='Filter by sprint'
          value={filterSprintId}
          onChange={setFilterSprintId}
          options={sprintOptions}
        />
      )}

      {Array.isReadonlyArrayNonEmpty(uniqueTypes) && (
        <Select ariaLabel='Filter by type' value={filterType} onChange={setFilterType} options={typeOptions} />
      )}

      {Array.isArrayNonEmpty(epics) && (
        <Select ariaLabel='Filter by epic' value={filterEpicId} onChange={setFilterEpicId} options={epicOptions} />
      )}

      {Array.isArrayNonEmpty(epics) && (
        <label className='flex items-center gap-1.5 text-[0.8rem] text-text-muted whitespace-nowrap cursor-pointer select-none'>
          <input type='checkbox' checked={hideEpics} onChange={changeHideEpics} />
          Hide epics
        </label>
      )}
    </>
  )
}

const SORT_OPTIONS = [
  { label: 'Created', value: 'created_at' },
  { label: 'Updated', value: 'updated' },
  { label: 'Priority', value: 'priority' },
  { label: 'Status', value: 'status' },
  { label: 'Title', value: 'title' },
  { label: 'Assignee', value: 'assignee' },
  { label: 'Number', value: 'number' },
] satisfies SelectOption<SortKey>[]

const SortControls = ({
  sortBy,
  setSortBy,
  sortDir,
  setSortDir,
}: {
  sortBy: SortKey
  setSortBy: (sortKey: SortKey) => void
  sortDir: 'asc' | 'desc'
  setSortDir: Dispatch<SetStateAction<'asc' | 'desc'>>
}): JSX.Element => {
  const reverseSort = useCallback((): void => {
    setSortDir((direction) => (direction === 'asc' ? 'desc' : 'asc'))
  }, [setSortDir])
  return (
    <span className='ml-auto max-sm:ml-0 max-sm:w-full flex gap-2 items-center flex-wrap'>
      <span className='text-sm text-text-muted'>Sort:</span>
      <Select ariaLabel='Sort by' value={sortBy} onChange={setSortBy} options={SORT_OPTIONS} />
      <Button
        type='button'
        variant='outline'
        size='sm'
        aria-label={sortDir === 'asc' ? 'Sort descending' : 'Sort ascending'}
        onClick={reverseSort}
      >
        {sortDir === 'asc' ? '↑' : '↓'}
      </Button>
    </span>
  )
}

interface ToolbarProps extends FilterSelectsProps {
  searchQuery: string
  setSearchQuery: (query: string) => void
  isSearchActive: boolean
  searchInputRef: RefObject<HTMLInputElement | null>
  searchRoute: ComponentProps<typeof SearchBox>['route']

  derivedStatuses: Readonly<StatusFilterOption[]>
  saved: ReturnType<typeof useSavedViews>
}

export const Toolbar = (props: ToolbarProps): JSX.Element => {
  const { searchQuery, setSearchQuery, isSearchActive, searchInputRef, derivedStatuses, saved, filters } = props
  const {
    filterStatuses,
    setFilterStatuses,
    filterPriorities,
    setFilterPriorities,
    filterDateField,
    setFilterDateField,
    filterDateFrom,
    setFilterDateFrom,
    filterDateTo,
    setFilterDateTo,
    sortBy,
    setSortBy,
    sortDir,
    setSortDir,
  } = filters

  return (
    <div
      className={[
        'flex gap-2 flex-wrap items-center mb-4 p-3 bg-surface rounded-lg border border-border',
        'shadow-elevation-sm',
      ].join(' ')}
    >
      <SearchBox
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        isSearchActive={isSearchActive}
        searchInputRef={searchInputRef}
        route={props.searchRoute}
      />

      <FiltersPopover
        derivedStatuses={derivedStatuses}
        filterStatuses={filterStatuses}
        setFilterStatuses={setFilterStatuses}
        filterPriorities={filterPriorities}
        setFilterPriorities={setFilterPriorities}
        filterDateField={filterDateField}
        setFilterDateField={setFilterDateField}
        filterDateFrom={filterDateFrom}
        setFilterDateFrom={setFilterDateFrom}
        filterDateTo={filterDateTo}
        setFilterDateTo={setFilterDateTo}
        isSearchActive={isSearchActive}
      />

      <FilterSelects
        filters={filters}
        uniqueProjects={props.uniqueProjects}
        sprints={props.sprints}
        uniqueTypes={props.uniqueTypes}
        epics={props.epics}
      />

      <SavedViewsControl saved={saved} />

      <SortControls sortBy={sortBy} setSortBy={setSortBy} sortDir={sortDir} setSortDir={setSortDir} />
    </div>
  )
}
