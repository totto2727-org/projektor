'use client'
import type { InputEvent, ChangeEvent, JSX, Dispatch, SetStateAction } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { categoryColor } from '@/features/issues/components/board-utils.ts'

import type { StatusFilterOption } from './derive.ts'
import { computeFiltersPopoverPosition } from './filters-popover-position.ts'
import type { FiltersPopoverPos } from './filters-popover-position.ts'
import { parseDateField } from './use-filter-url-sync.ts'

const ACTIVE_PILL_FONT_WEIGHT = 600
const INACTIVE_PILL_FONT_WEIGHT = 400
const NO_ACTIVE_FILTERS = 0
const ACTIVE_DATE_FILTER_COUNT = 1

export type DateField = '' | 'completed' | 'updated'

const inactivePill = {
  border: '1px solid var(--border)',
  background: 'var(--bg)',
  color: 'var(--text)',
  fontWeight: INACTIVE_PILL_FONT_WEIGHT,
}
const activePill = (background: string): typeof inactivePill => ({
  border: 'none',
  background,
  color: 'var(--on-accent)',
  fontWeight: ACTIVE_PILL_FONT_WEIGHT,
})
const activeFilterPill = activePill('var(--accent)')
const filterToggleStyles = {
  inactive: {
    enabled: { ...inactivePill, cursor: 'pointer', opacity: 1 },
    disabled: { ...inactivePill, cursor: 'default', opacity: 0.4 },
  },
  active: {
    enabled: { ...activeFilterPill, cursor: 'pointer', opacity: 1 },
    disabled: { ...activeFilterPill, cursor: 'default', opacity: 0.4 },
  },
}
const priorityPills = (['urgent', 'high', 'medium', 'low'] as const).map((priority) => ({
  priority,
  selectedStyle: activePill(`var(--priority-${priority}-solid)`),
}))

const StatusPills = ({
  derivedStatuses,
  filterStatuses,
  setFilterStatuses,
}: {
  derivedStatuses: Readonly<StatusFilterOption[]>
  filterStatuses: string[]
  setFilterStatuses: Dispatch<SetStateAction<string[]>>
}): JSX.Element => (
  <div className='flex flex-wrap gap-1 mb-3'>
    {derivedStatuses.map((selectedStatus) => {
      const active = filterStatuses.includes(selectedStatus.id)
      return (
        <button
          type='button'
          key={selectedStatus.id}
          aria-pressed={active}
          // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- Each status toggle uses its current id and selected state.
          onClick={() => {
            setFilterStatuses((prev) =>
              active ? prev.filter((id) => id !== selectedStatus.id) : [...prev, selectedStatus.id],
            )
          }}
          className='py-1 px-[0.625rem] rounded-full cursor-pointer text-[0.8rem]'
          style={active ? activePill(categoryColor(selectedStatus.category)) : inactivePill}
        >
          {selectedStatus.name}
        </button>
      )
    })}
  </div>
)

const PriorityPills = ({
  filterPriorities,
  setFilterPriorities,
}: {
  filterPriorities: string[]
  setFilterPriorities: Dispatch<SetStateAction<string[]>>
}): JSX.Element => (
  <div className='flex flex-wrap gap-1'>
    {priorityPills.map(({ priority, selectedStyle }) => {
      const active = filterPriorities.includes(priority)
      return (
        <button
          type='button'
          key={priority}
          aria-pressed={active}
          // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- Each priority toggle uses its current value and selected state.
          onClick={() => {
            setFilterPriorities((prev) =>
              active ? prev.filter((selectedPriority) => selectedPriority !== priority) : [...prev, priority],
            )
          }}
          className='py-1 px-[0.625rem] rounded-full cursor-pointer text-[0.8rem] capitalize'
          style={active ? selectedStyle : inactivePill}
        >
          {priority}
        </button>
      )
    })}
  </div>
)

const DateRangeFilter = ({
  filterDateField,
  setFilterDateField,
  filterDateFrom,
  setFilterDateFrom,
  filterDateTo,
  setFilterDateTo,
}: {
  filterDateField: DateField
  setFilterDateField: Dispatch<SetStateAction<DateField>>
  filterDateFrom: string
  setFilterDateFrom: Dispatch<SetStateAction<string>>
  filterDateTo: string
  setFilterDateTo: Dispatch<SetStateAction<string>>
}): JSX.Element => {
  const changeDateFrom = useCallback(
    (event: InputEvent<HTMLInputElement>): void => {
      setFilterDateFrom(event.currentTarget.value)
    },
    [setFilterDateFrom],
  )
  const changeDateTo = useCallback(
    (event: InputEvent<HTMLInputElement>): void => {
      setFilterDateTo(event.currentTarget.value)
    },
    [setFilterDateTo],
  )
  const changeDateField = useCallback(
    (event: ChangeEvent<HTMLSelectElement>): void => {
      setFilterDateField(parseDateField(event.currentTarget.value))
    },
    [setFilterDateField],
  )
  const renderDateRangeInputs = (): JSX.Element => (
    <div className='flex gap-2 mt-2'>
      <label className='flex-1 text-[0.7rem] text-text-muted'>
        From (UTC){' '}
        <input
          type='date'
          aria-label='From date'
          value={filterDateFrom}
          onInput={changeDateFrom}
          className='w-full px-2 py-[0.3rem] border border-border rounded text-sm bg-bg text-text-base mt-[0.2rem]'
        />
      </label>
      <label className='flex-1 text-[0.7rem] text-text-muted'>
        To (UTC){' '}
        <input
          type='date'
          aria-label='To date'
          value={filterDateTo}
          onInput={changeDateTo}
          className='w-full px-2 py-[0.3rem] border border-border rounded text-sm bg-bg text-text-base mt-[0.2rem]'
        />
      </label>
    </div>
  )

  return (
    <>
      {/* Date range (PROJ-212) — bound a chosen timestamp column server-side */}
      <div className='text-[0.7rem] font-semibold text-text-muted uppercase tracking-[0.04em] mb-2 mt-3'>
        Date range
      </div>
      <select
        aria-label='Date filter field'
        value={filterDateField}
        onChange={changeDateField}
        className='w-full px-2 py-[0.3rem] border border-border rounded text-sm bg-bg text-text-base cursor-pointer'
      >
        <option value=''>No date filter</option>
        <option value='completed'>Completed date</option>
        <option value='updated'>Last edited date</option>
      </select>
      {filterDateField && renderDateRangeInputs()}
    </>
  )
}

interface FiltersPopoverProps {
  derivedStatuses: Readonly<StatusFilterOption[]>
  filterStatuses: string[]
  setFilterStatuses: Dispatch<SetStateAction<string[]>>
  filterPriorities: string[]
  setFilterPriorities: Dispatch<SetStateAction<string[]>>
  filterDateField: DateField
  setFilterDateField: Dispatch<SetStateAction<DateField>>
  filterDateFrom: string
  setFilterDateFrom: Dispatch<SetStateAction<string>>
  filterDateTo: string
  setFilterDateTo: Dispatch<SetStateAction<string>>
  isSearchActive: boolean
}

const FiltersToggleButton = ({
  buttonRef,
  isSearchActive,
  activeFilterCount,
  onToggle,
}: {
  buttonRef: { current: HTMLButtonElement | null }
  isSearchActive: boolean
  activeFilterCount: number
  onToggle: () => void
}): JSX.Element => {
  const styles = activeFilterCount > NO_ACTIVE_FILTERS ? filterToggleStyles.active : filterToggleStyles.inactive

  return (
    <button
      ref={buttonRef}
      type='button'
      disabled={isSearchActive}
      onClick={onToggle}
      className='py-1 px-[0.625rem] rounded-full text-[0.8rem] transition-opacity duration-150'
      style={isSearchActive ? styles.disabled : styles.enabled}
    >
      {activeFilterCount > NO_ACTIVE_FILTERS ? `Filters (${activeFilterCount})` : 'Filters'}
    </button>
  )
}

const FiltersPopoverContent = (
  props: Pick<
    FiltersPopoverProps,
    | 'derivedStatuses'
    | 'filterStatuses'
    | 'setFilterStatuses'
    | 'filterPriorities'
    | 'setFilterPriorities'
    | 'filterDateField'
    | 'setFilterDateField'
    | 'filterDateFrom'
    | 'setFilterDateFrom'
    | 'filterDateTo'
    | 'setFilterDateTo'
  > & { activeFilterCount: number },
): JSX.Element => {
  const {
    derivedStatuses,
    filterStatuses,
    setFilterStatuses,
    filterPriorities,
    setFilterPriorities,
    setFilterDateField,
    setFilterDateFrom,
    setFilterDateTo,
    activeFilterCount,
  } = props
  const clearAll = useCallback((): void => {
    setFilterStatuses([])
    setFilterPriorities([])
    setFilterDateField('')
    setFilterDateFrom('')
    setFilterDateTo('')
  }, [setFilterStatuses, setFilterPriorities, setFilterDateField, setFilterDateFrom, setFilterDateTo])
  return (
    <>
      <div className='text-[0.7rem] font-semibold text-text-muted uppercase tracking-[0.04em] mb-2'>Status</div>
      <StatusPills
        derivedStatuses={derivedStatuses}
        filterStatuses={filterStatuses}
        setFilterStatuses={setFilterStatuses}
      />
      <div className='text-[0.7rem] font-semibold text-text-muted uppercase tracking-[0.04em] mb-2'>Priority</div>
      <PriorityPills filterPriorities={filterPriorities} setFilterPriorities={setFilterPriorities} />
      <DateRangeFilter
        filterDateField={props.filterDateField}
        setFilterDateField={props.setFilterDateField}
        filterDateFrom={props.filterDateFrom}
        setFilterDateFrom={props.setFilterDateFrom}
        filterDateTo={props.filterDateTo}
        setFilterDateTo={props.setFilterDateTo}
      />
      {activeFilterCount > NO_ACTIVE_FILTERS && (
        <div className='border-t border-border pt-2 mt-3'>
          <button
            type='button'
            onClick={clearAll}
            className='bg-transparent border-none text-text-muted cursor-pointer text-[0.8rem] p-0'
          >
            ✕ Clear all
          </button>
        </div>
      )}
    </>
  )
}

export const FiltersPopover = ({
  derivedStatuses,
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
  isSearchActive,
}: FiltersPopoverProps): JSX.Element => {
  const [showFiltersPopover, setShowFiltersPopover] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [popoverPos, setPopoverPos] = useState<FiltersPopoverPos>()

  const reposition = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect()
    if (rect) {
      setPopoverPos(computeFiltersPopoverPosition(rect))
    }
  }, [])

  useEffect((): (() => void) | undefined => {
    if (!showFiltersPopover) {
      return undefined
    }
    const onPointer = function onPointer(event: MouseEvent): void {
      const { target } = event
      if (!(target instanceof Node)) {
        setShowFiltersPopover(false)
        return
      }
      if (containerRef.current?.contains(target) !== true && popoverRef.current?.contains(target) !== true) {
        setShowFiltersPopover(false)
      }
    }
    /*
     * Orientation change / desktop resize can invalidate a clamped position computed
     * at open time (e.g. rotating the phone the popover was flipped-above on).
     */
    window.addEventListener('resize', reposition)
    document.addEventListener('mousedown', onPointer)
    return () => {
      window.removeEventListener('resize', reposition)
      document.removeEventListener('mousedown', onPointer)
    }
  }, [showFiltersPopover, reposition])

  const togglePopover = useCallback((): void => {
    if (showFiltersPopover) {
      setShowFiltersPopover(false)
    } else {
      reposition()
      setShowFiltersPopover(true)
    }
  }, [showFiltersPopover, reposition])
  const dateFilterActive = Boolean(filterDateField && (filterDateFrom || filterDateTo))
  const activeFilterCount =
    filterStatuses.length + filterPriorities.length + (dateFilterActive ? ACTIVE_DATE_FILTER_COUNT : NO_ACTIVE_FILTERS)

  return (
    <div className='relative' ref={containerRef}>
      <FiltersToggleButton
        buttonRef={buttonRef}
        isSearchActive={isSearchActive}
        activeFilterCount={activeFilterCount}
        onToggle={togglePopover}
      />
      {showFiltersPopover && popoverPos && (
        <div
          ref={popoverRef}
          className='fixed z-[200] bg-surface border border-border rounded-lg p-3 shadow-elevation-sm min-w-64 max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain'
          style={popoverPos}
        >
          <FiltersPopoverContent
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
            activeFilterCount={activeFilterCount}
          />
        </div>
      )}
    </div>
  )
}
