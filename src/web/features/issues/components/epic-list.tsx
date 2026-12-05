'use client'
import { String, Array, Iterable, Predicate, Schema } from 'effect'
import { useActionState, useCallback, useId, useMemo, useState } from 'react'
import type { InputEvent, Dispatch, JSX, SetStateAction } from 'react'

import { hasMultipleItems } from '#contracts/item-count.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Button } from '@/components/ui/button.tsx'
import { Card } from '@/components/ui/card.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { EmptyState } from '@/components/ui/empty-state.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Select } from '@/components/ui/select.tsx'
import { createIssue } from '@/features/issues/actions.ts'
import { Priority, RequiredText, TitleText, useIssueForm } from '@/features/issues/forms.ts'
import { statusDisplayName } from '@/features/issues/lib/status.ts'
import { issueUrl } from '@/features/issues/utils/issue-url.ts'
import { issuePriorityStyles, PRIORITY_OPTIONS } from '@/features/issues/utils/issue-utils.ts'
import { useUnsavedUnloadGuard } from '@/features/issues/utils/use-unsaved-unload-guard.ts'
import type { EpicsInitialData } from '@/features/issues/views/epics-page.tsx'

import { issueStatusStyles, sortIssues } from './board-utils.ts'
import type { Issue, ProjectLookup as ProjectMeta, SortKey } from './board-utils.ts'
import type { StatusFilterOption } from './issue-list/derive.ts'
import type { DateField } from './issue-list/filters-popover.tsx'
import { FiltersPopover } from './issue-list/filters-popover.tsx'
import { useIssueFilters } from './issue-list/use-issue-filters.ts'

interface EpicRollup {
  done: number
  remaining: number
  total: number
}

/*
 * PROJ-441: rollup is attached server-side per item when includeRollups=1 is passed —
 * see the /api/issues fetch in useEpicsData below.
 */
type EpicItem = Issue & { rollup?: EpicRollup }

const FIRST_PROJECT_INDEX = 0
const EMPTY_ROLLUP_TOTAL = 0

type EpicRollupDisplay = { kind: 'empty'; label: '—' } | { kind: 'summary'; label: string }

const epicRollupDisplay = (rollup: EpicRollup | null | undefined): EpicRollupDisplay => {
  if (Predicate.isNullish(rollup) || rollup.total === EMPTY_ROLLUP_TOTAL) {
    return { kind: 'empty', label: '—' }
  }
  return { kind: 'summary', label: `${rollup.done} done · ${rollup.remaining} remaining` }
}

const PRIORITY_LABEL: Record<string, string> = {
  high: 'High',
  low: 'Low',
  medium: 'Medium',
  none: 'None',
  urgent: 'Urgent',
}

const TH_CLASS =
  'text-left px-3 py-2 text-xs font-semibold text-text-muted uppercase tracking-[0.05em] border-b-2 border-border'
const CELL_CLASS =
  'px-3 py-[0.625rem] border-b border-border align-middle group-hover:bg-surface [tr:last-child_&]:border-b-0'
const MODAL_CLASS = 'bg-bg border border-border rounded-lg p-6 w-full sm:max-w-[480px] overscroll-contain'

const defaultCreateProjectId = function defaultCreateProjectId(
  projectId: string | null,
  projects: Readonly<ProjectMeta[]>,
): string {
  const selected =
    Predicate.isNotNullish(projectId) && String.isNonEmpty(projectId)
      ? projects.find((project) => project.id === projectId)
      : undefined
  return selected?.id ?? projects.at(FIRST_PROJECT_INDEX)?.id ?? ''
}

const computeDerivedStatuses = function computeDerivedStatuses(epics: Readonly<Issue[]>): StatusFilterOption[] {
  const derived: StatusFilterOption[] = []
  const seen = new Set<string>()
  Iterable.forEach(epics, (ep) => {
    if (isNonEmptyText(ep.status_id) && !seen.has(ep.status_id)) {
      seen.add(ep.status_id)
      derived.push({
        id: ep.status_id,
        name: ep.status_name ?? ep.status_key ?? ep.status_id,
        category: ep.status_category ?? '',
      })
    }
  })
  return derived
}

const sortIndicator = function sortIndicator(
  key: SortKey,
  sortBy: SortKey,
  sortDir: 'asc' | 'desc',
): JSX.Element | undefined {
  if (sortBy !== key) {
    return undefined
  }
  return <span className='ml-1 opacity-60'>{sortDir === 'asc' ? '↑' : '↓'}</span>
}

interface EpicListHeaderProps {
  derivedStatuses: StatusFilterOption[]
  filterStatuses: string[]
  setFilterStatuses: (statuses: string[] | ((prev: string[]) => string[])) => void
  filterPriorities: string[]
  setFilterPriorities: (priorities: string[] | ((prev: string[]) => string[])) => void
  filterDateField: DateField
  setFilterDateField: (field: DateField | ((prev: DateField) => DateField)) => void
  filterDateFrom: string
  setFilterDateFrom: (date: string | ((prev: string) => string)) => void
  filterDateTo: string
  setFilterDateTo: (date: string | ((prev: string) => string)) => void
  epicTypeId: string | undefined
  onOpenCreate: () => void
}

const EpicListHeader = (props: EpicListHeaderProps): JSX.Element => (
  <div className='flex items-center justify-between mb-4 gap-2 flex-wrap'>
    <FiltersPopover
      derivedStatuses={props.derivedStatuses}
      filterStatuses={props.filterStatuses}
      setFilterStatuses={props.setFilterStatuses}
      filterPriorities={props.filterPriorities}
      setFilterPriorities={props.setFilterPriorities}
      filterDateField={props.filterDateField}
      setFilterDateField={props.setFilterDateField}
      filterDateFrom={props.filterDateFrom}
      setFilterDateFrom={props.setFilterDateFrom}
      filterDateTo={props.filterDateTo}
      setFilterDateTo={props.setFilterDateTo}
      isSearchActive={false}
    />
    {isNonEmptyText(props.epicTypeId) && (
      <Button variant='primary' size='sm' onClick={props.onOpenCreate}>
        + New Epic
      </Button>
    )}
  </div>
)

const CreateEpicSchema = Schema.Struct({
  createTitle: TitleText,
  createProjectId: RequiredText,
  createPriority: Priority,
})

interface CreateEpicForm {
  showCreate: boolean
  closeCreate: () => void
  createTitle: string
  setCreateTitle: Dispatch<SetStateAction<string>>
  createProjectId: string
  setCreateProjectId: Dispatch<SetStateAction<string>>
  createPriority: string
  setCreatePriority: Dispatch<SetStateAction<string>>
  submitting: boolean
  createValid: boolean
  createError: string | undefined
  openCreate: () => void
  submitCreate: (formData: FormData) => void
}

const useCreateEpicForm = function useCreateEpicForm(
  projectId: string | null,
  projects: Readonly<ProjectMeta[]>,
  epicTypeId: string | undefined,
): CreateEpicForm {
  const [createRequested, setCreateRequested] = useState(false)
  const createForm = useIssueForm({ createTitle: '', createProjectId: '', createPriority: 'medium' }, CreateEpicSchema)
  const [createTitle, setCreateTitle] = createForm.field('createTitle')
  const [createProjectId, setCreateProjectId] = createForm.field('createProjectId')
  const [createPriority, setCreatePriority] = createForm.field('createPriority')
  const [result, submitCreate, submitting] = useActionState(createIssue, undefined)
  const [openedResult, setOpenedResult] = useState(result)
  const createError =
    result && result !== openedResult && !result.ok ? `Failed to create epic: ${result.message}` : undefined
  const showCreate = createRequested && (result === openedResult || result?.ok !== true)
  useUnsavedUnloadGuard(showCreate && Boolean(createTitle.trim()))

  const closeCreate = useCallback(() => {
    setCreateRequested(false)
  }, [])

  const openCreate = function openCreate(): void {
    setCreateProjectId(defaultCreateProjectId(projectId, projects))
    setCreateTitle('')
    setCreatePriority('medium')
    setOpenedResult(result)
    setCreateRequested(true)
  }

  return {
    showCreate,
    closeCreate,
    createTitle,
    setCreateTitle,
    createProjectId,
    setCreateProjectId,
    createPriority,
    setCreatePriority,
    submitting,
    createValid: createForm.isValid && Predicate.isNotNullish(epicTypeId),
    createError,
    openCreate,
    submitCreate,
  }
}

interface EpicsTableProps {
  epics: EpicItem[]
  filteredEpics: EpicItem[]
  sortBy: SortKey
  sortDir: 'asc' | 'desc'
  togglePrioritySort: () => void
}

const renderEpicTableHead = (
  sortBy: SortKey,
  sortDir: EpicsTableProps['sortDir'],
  togglePrioritySort: EpicsTableProps['togglePrioritySort'],
): JSX.Element => (
  <thead>
    <tr>
      <th className={TH_CLASS}>Title</th>
      <th className={TH_CLASS}>Status</th>
      <th className={`${TH_CLASS} cursor-pointer select-none hover:text-text-base`} onClick={togglePrioritySort}>
        Priority{sortIndicator('priority', sortBy, sortDir)}
      </th>
      <th className={TH_CLASS}>Children</th>
    </tr>
  </thead>
)

interface EpicRowProps {
  ep: Issue
  rollup: EpicRollup | undefined
}

const EpicRow = ({ ep, rollup }: EpicRowProps): JSX.Element => {
  const rollupDisplay = epicRollupDisplay(rollup)
  return (
    <tr className='group'>
      <td className={CELL_CLASS}>
        <a href={issueUrl(ep, ep.workspaceSlug)} className='text-text-base no-underline font-medium hover:underline'>
          {ep.title}
        </a>
      </td>
      <td className={CELL_CLASS}>
        <span className='font-medium text-[0.8rem]' style={issueStatusStyles(ep.status_category).label}>
          {statusDisplayName(ep.status_name, ep.status_key)}
        </span>
      </td>
      <td className={CELL_CLASS}>
        <span className='inline-flex items-center px-[0.45rem] py-[0.1rem] rounded-[3px] text-xs font-medium'>
          {PRIORITY_LABEL[ep.priority] ?? ep.priority}
        </span>
      </td>
      <td className={CELL_CLASS}>
        {rollupDisplay.kind === 'empty' ? (
          <span className='font-mono text-xs text-text-muted'>—</span>
        ) : (
          <span className='text-xs text-text-muted'>{rollupDisplay.label}</span>
        )}
      </td>
    </tr>
  )
}

const renderEpicTableBody = (sorted: EpicItem[]): JSX.Element => (
  <tbody>
    {sorted.map((ep) => (
      <EpicRow key={ep.id} ep={ep} rollup={ep.rollup} />
    ))}
  </tbody>
)

const EpicMobileCard = ({ ep, rollup }: EpicRowProps): JSX.Element => {
  const rollupDisplay = epicRollupDisplay(rollup)
  return (
    <Card>
      <a href={issueUrl(ep, ep.workspaceSlug)} className='text-text-base no-underline font-medium hover:underline'>
        {ep.title}
      </a>
      <div className='flex justify-between items-center gap-2'>
        <span className='font-medium text-[0.8rem]' style={issueStatusStyles(ep.status_category).label}>
          {statusDisplayName(ep.status_name, ep.status_key)}
        </span>
        <span className='text-xs font-medium'>{PRIORITY_LABEL[ep.priority] ?? ep.priority}</span>
      </div>
      <div className='text-xs text-text-muted'>{rollupDisplay.label}</div>
    </Card>
  )
}

const EpicsTable = ({ epics, filteredEpics, sortBy, sortDir, togglePrioritySort }: EpicsTableProps): JSX.Element => {
  if (Array.isArrayEmpty(epics)) {
    return <EmptyState title='No epics found. Use the button above to create one.' />
  }
  if (Array.isArrayEmpty(filteredEpics)) {
    return <EmptyState title='No epics match the active filters.' />
  }
  /* The sortIssues signature is Issue[] => Issue[]; the sort is a pure reorder, so the
   * rollup field carried by EpicItem survives — safe to cast back. */
  const sorted = sortIssues(filteredEpics, sortBy, sortDir) as EpicItem[]

  return (
    <>
      <div className='overflow-x-auto max-sm:hidden'>
        <table className='w-full border-collapse text-sm' aria-label='Epics'>
          {renderEpicTableHead(sortBy, sortDir, togglePrioritySort)}
          {renderEpicTableBody(sorted)}
        </table>
      </div>
      <div className='hidden max-sm:flex max-sm:flex-col max-sm:gap-3'>
        {sorted.map((ep) => (
          <EpicMobileCard key={ep.id} ep={ep} rollup={ep.rollup} />
        ))}
      </div>
    </>
  )
}

interface CreateEpicModalProps {
  showCreate: boolean
  closeCreate: () => void
  createTitle: string
  setCreateTitle: (title: string) => void
  createProjectId: string
  setCreateProjectId: (projectId: string) => void
  createPriority: string
  setCreatePriority: (priority: string) => void
  submitting: boolean
  createError: string | undefined
  projects: Readonly<ProjectMeta[]>
  createValid: boolean
  workspaceSlug?: string
  epicTypeId: string | undefined
  submitCreate: (formData: FormData) => void
}

const EpicTitleField = ({
  formId,
  createTitle,
  setCreateTitle,
}: {
  formId: string
  createTitle: string
  setCreateTitle: (value: string) => void
}): JSX.Element => {
  const changeTitle = useCallback(
    (event: InputEvent<HTMLInputElement>): void => {
      setCreateTitle(event.currentTarget.value)
    },
    [setCreateTitle],
  )
  return (
    <div className='mb-[0.875rem]'>
      <label
        htmlFor={`${formId}-title`}
        className='block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
      >
        Title *
      </label>
      <Input
        id={`${formId}-title`}
        name='title'
        maxLength={500}
        type='text'
        value={createTitle}
        onInput={changeTitle}
        placeholder='Epic title'
        required
      />
    </div>
  )
}

const renderEpicFormActions = (submitting: boolean, createValid: boolean, closeCreate: () => void): JSX.Element => (
  <div className='flex gap-2'>
    <Button type='submit' variant='primary' disabled={submitting || !createValid}>
      {submitting ? 'Creating…' : 'Create Epic'}
    </Button>
    <Button variant='outline' onClick={closeCreate}>
      Cancel
    </Button>
  </div>
)

const CreateEpicModal = ({
  showCreate,
  closeCreate,
  createTitle,
  setCreateTitle,
  createProjectId,
  setCreateProjectId,
  createPriority,
  setCreatePriority,
  submitting,
  createError,
  projects,
  createValid,
  workspaceSlug,
  epicTypeId,
  submitCreate,
}: CreateEpicModalProps): undefined | JSX.Element => {
  const formId = useId()
  const projectOptions = useMemo(() => projects.map(({ id, name }) => ({ label: name, value: id })), [projects])
  if (!showCreate) {
    return undefined
  }
  const renderEpicProjectField = (): JSX.Element => (
    <div>
      <label
        htmlFor={`${formId}-project`}
        className='block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
      >
        Project
      </label>
      <Select
        id={`${formId}-project`}
        ariaLabel='Select project'
        value={createProjectId}
        onChange={setCreateProjectId}
        options={projectOptions}
      />
    </div>
  )

  const renderEpicPriorityField = (): JSX.Element => (
    <div>
      <label
        htmlFor={`${formId}-priority`}
        className='block text-[0.78rem] font-semibold text-text-muted mb-[0.3rem] uppercase tracking-[0.04em]'
      >
        Priority
      </label>
      <Select
        id={`${formId}-priority`}
        ariaLabel='Select priority'
        value={createPriority}
        onChange={setCreatePriority}
        capitalize
        options={PRIORITY_OPTIONS}
        buttonStyle={issuePriorityStyles(createPriority).button}
      />
    </div>
  )

  return (
    <Dialog
      open={showCreate}
      onClose={closeCreate}
      ariaLabel='Create new epic'
      // oxlint-disable-next-line react/forbid-component-props -- Preserve the epic creation dialog layout and responsive dimensions.
      className={MODAL_CLASS}
    >
      <h2 className='mb-5 text-lg font-bold text-text-base'>New Epic</h2>

      {isNonEmptyText(createError) && (
        <p role='alert' className='text-danger-text mb-3 text-sm'>
          {createError}
        </p>
      )}

      <form action={submitCreate}>
        {isNonEmptyText(workspaceSlug) && <input type='hidden' name='workspaceSlug' value={workspaceSlug} />}
        <input type='hidden' name='projectId' value={createProjectId} />
        <input type='hidden' name='priority' value={createPriority} />
        {isNonEmptyText(epicTypeId) && <input type='hidden' name='typeId' value={epicTypeId} />}
        <EpicTitleField formId={formId} createTitle={createTitle} setCreateTitle={setCreateTitle} />

        <div className='flex gap-3 mb-5 flex-wrap items-end'>
          {hasMultipleItems(projects) && renderEpicProjectField()}

          {renderEpicPriorityField()}
        </div>

        {renderEpicFormActions(submitting, createValid, closeCreate)}
      </form>
    </Dialog>
  )
}

const useEpicSort = function useEpicSort(): {
  sortBy: SortKey
  sortDir: 'asc' | 'desc'
  togglePrioritySort: () => void
} {
  const [sortBy, setSortBy] = useState<SortKey>('created_at')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  const togglePrioritySort = useCallback((): void => {
    if (sortBy === 'priority') {
      setSortDir((direction) => (direction === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortBy('priority')
      setSortDir('asc')
    }
  }, [sortBy])

  return { sortBy, sortDir, togglePrioritySort }
}

export const EpicList = ({
  workspaceSlug,
  initialData,
}: {
  workspaceSlug: string
  initialData: EpicsInitialData
}): JSX.Element => {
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
  } = useIssueFilters(initialData.search, initialData.project.key, initialData.projects)

  const projectId = initialData.project.id
  const { projects } = initialData
  const epicTypeId = initialData.taskTypes.find((entry) => entry.key === 'epic')?.id

  const { sortBy, sortDir, togglePrioritySort } = useEpicSort()

  const epics: EpicItem[] = initialData.page.items

  const {
    showCreate,
    closeCreate,
    createTitle,
    setCreateTitle,
    createProjectId,
    setCreateProjectId,
    createPriority,
    setCreatePriority,
    submitting,
    createValid,
    createError,
    openCreate,
    submitCreate,
  } = useCreateEpicForm(projectId, projects, epicTypeId)

  const filteredEpics = epics
  const derivedStatuses = computeDerivedStatuses(epics)

  return (
    <div>
      <EpicListHeader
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
        epicTypeId={epicTypeId}
        onOpenCreate={openCreate}
      />

      <EpicsTable
        epics={epics}
        filteredEpics={filteredEpics}
        sortBy={sortBy}
        sortDir={sortDir}
        togglePrioritySort={togglePrioritySort}
      />

      <CreateEpicModal
        showCreate={showCreate}
        closeCreate={closeCreate}
        createTitle={createTitle}
        setCreateTitle={setCreateTitle}
        createProjectId={createProjectId}
        setCreateProjectId={setCreateProjectId}
        createPriority={createPriority}
        setCreatePriority={setCreatePriority}
        submitting={submitting}
        createError={createError}
        createValid={createValid}
        workspaceSlug={workspaceSlug}
        epicTypeId={epicTypeId}
        projects={projects}
        submitCreate={submitCreate}
      />
    </div>
  )
}
