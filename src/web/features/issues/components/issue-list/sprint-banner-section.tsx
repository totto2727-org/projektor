'use client'
import { String, Array, Predicate, Schema } from 'effect'
import type { InputEvent, InputEventHandler, SubmitEvent, JSX, Dispatch, SetStateAction } from 'react'
import { useCallback, useState } from 'react'

import { asyncEventHandler } from '@/async-event-handler.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'
import { updateSprint } from '@/features/issues/actions.ts'
import type { Issue } from '@/features/issues/components/board-utils.ts'
import { RequiredText, Text, useIssueForm } from '@/features/issues/forms.ts'
import { dateInputToUnix, formatUnixDate, unixToDateInput } from '@/features/issues/utils/date-input.ts'

export interface SprintDetail {
  id: string
  name: string
  status: 'planned' | 'active' | 'completed'
  startDate: number | null
  endDate: number | null
  goal: string | null
  projectId: string
}

// The banner treats epoch zero as an unset date; negative Unix seconds are scheduled dates.
const sprintDateInput = (timestamp: number | null): string =>
  Predicate.isTruthy(timestamp) ? unixToDateInput(timestamp) : ''

const sprintStatusStyle = function sprintStatusStyle(status: SprintDetail['status']): {
  background: string
  color: string
  borderColor: string
} {
  if (status === 'active') {
    return {
      background: 'var(--sprint-active-bg)',
      color: 'var(--status-in-progress)',
      borderColor: 'var(--sprint-active-border)',
    }
  }
  if (status === 'completed') {
    return {
      background: 'var(--sprint-completed-bg)',
      color: 'var(--status-done)',
      borderColor: 'var(--sprint-completed-border)',
    }
  }
  return { background: 'var(--surface)', color: 'var(--text-muted)', borderColor: 'var(--border)' }
}

const PERCENT_SCALE = 100
const MAX_SPRINT_NAME_LENGTH = 255
const MAX_SPRINT_GOAL_LENGTH = 2000

const SprintProgress = ({ issues }: { issues: Issue[] }): undefined | JSX.Element => {
  if (Array.isArrayEmpty(issues)) {
    return undefined
  }
  const doneCount = issues.filter((issue) => issue.status_category === 'done').length
  const totalCount = issues.length
  const pct = Math.round((doneCount / totalCount) * PERCENT_SCALE)
  return (
    <div className='mt-2'>
      <div className='flex justify-between text-[0.72rem] text-text-muted mb-1'>
        <span>
          {doneCount}/{totalCount} done
        </span>
        <span>{pct}%</span>
      </div>
      <div className='h-1.5 bg-bg rounded-full overflow-hidden border border-border'>
        {/* oxlint-disable-next-line react-perf/jsx-no-new-object-as-prop -- The progress bar width follows the current sprint completion percentage. */}
        <div className='h-full rounded-full transition-[width] duration-300 bg-accent' style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

const SprintFormSchema = Schema.Struct({
  name: RequiredText.check(Schema.isMaxLength(MAX_SPRINT_NAME_LENGTH)),
  goal: Text.check(Schema.isMaxLength(MAX_SPRINT_GOAL_LENGTH)),
  status: Schema.Literals(['planned', 'active', 'completed']),
  start: Text,
  end: Text,
})

type SprintForm = ReturnType<typeof useIssueForm<typeof SprintFormSchema.Type>>

const SPRINT_EDIT_INPUT_CLASS = [
  'px-2 py-[0.3rem] border border-border rounded text-sm bg-bg text-text-base',
  'font-normal normal-case tracking-normal mt-[0.2rem]',
].join(' ')

const useSprintTextInput = (setValue: Dispatch<SetStateAction<string>>): InputEventHandler<HTMLInputElement> =>
  useCallback(
    (event: InputEvent<HTMLInputElement>): void => {
      setValue(event.currentTarget.value)
    },
    [setValue],
  )

const renderSprintEditName = (sprintEditName: string, onInput: InputEventHandler<HTMLInputElement>): JSX.Element => (
  <label className='block text-[0.72rem] font-semibold text-text-muted uppercase tracking-[0.04em]'>
    Name *
    <input
      type='text'
      value={sprintEditName}
      onInput={onInput}
      required
      maxLength={MAX_SPRINT_NAME_LENGTH}
      className={`w-full ${SPRINT_EDIT_INPUT_CLASS}`}
    />
  </label>
)

const renderSprintEditStatus = (
  sprintEditStatus: SprintDetail['status'],
  setSprintEditStatus: Dispatch<SetStateAction<SprintDetail['status']>>,
): JSX.Element => (
  <label className='block text-[0.72rem] font-semibold text-text-muted uppercase tracking-[0.04em]'>
    Status
    <select
      value={sprintEditStatus}
      // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- The control updates this form field from the current select event.
      onChange={(event) => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Preserve the existing select value and validation path, including directly supplied DOM values.
        setSprintEditStatus(event.target.value as 'planned' | 'active' | 'completed')
      }}
      className={`cursor-pointer ${SPRINT_EDIT_INPUT_CLASS}`}
    >
      <option value='planned'>Planned</option>
      <option value='active'>Active</option>
      <option value='completed'>Completed</option>
    </select>
  </label>
)

const renderSprintEditStart = (sprintEditStart: string, onInput: InputEventHandler<HTMLInputElement>): JSX.Element => (
  <label className='block text-[0.72rem] font-semibold text-text-muted uppercase tracking-[0.04em]'>
    Start date
    <input type='date' value={sprintEditStart} onInput={onInput} className={SPRINT_EDIT_INPUT_CLASS} />
  </label>
)

const renderSprintEditEnd = (sprintEditEnd: string, onInput: InputEventHandler<HTMLInputElement>): JSX.Element => (
  <label className='block text-[0.72rem] font-semibold text-text-muted uppercase tracking-[0.04em]'>
    End date
    <input type='date' value={sprintEditEnd} onInput={onInput} className={SPRINT_EDIT_INPUT_CLASS} />
  </label>
)

const SprintEditFields = ({ form }: { form: SprintForm }): JSX.Element => {
  const [name, setName] = form.field('name')
  const changeName = useSprintTextInput(setName)
  const [start, setStart] = form.field('start')
  const changeStart = useSprintTextInput(setStart)
  const [end, setEnd] = form.field('end')
  const changeEnd = useSprintTextInput(setEnd)
  return (
    <div className='flex gap-3 flex-wrap items-end'>
      <div className='flex-1 min-w-[160px]'>{renderSprintEditName(name, changeName)}</div>
      <div>{renderSprintEditStatus(...form.field('status'))}</div>
      <div>{renderSprintEditStart(start, changeStart)}</div>
      <div>{renderSprintEditEnd(end, changeEnd)}</div>
    </div>
  )
}

const renderSprintEditGoal = (sprintEditGoal: string, onInput: InputEventHandler<HTMLInputElement>): JSX.Element => (
  <div>
    <label className='block text-[0.72rem] font-semibold text-text-muted uppercase tracking-[0.04em]'>
      Goal
      <input
        type='text'
        value={sprintEditGoal}
        onInput={onInput}
        maxLength={MAX_SPRINT_GOAL_LENGTH}
        placeholder='What do you want to achieve this sprint?'
        className={`w-full ${SPRINT_EDIT_INPUT_CLASS}`}
      />
    </label>
  </div>
)

const renderSprintEditActions = (
  sprintEditSaving: boolean,
  sprintEditName: string,
  closeSprintEdit: () => void,
): JSX.Element => (
  <div className='flex gap-2'>
    <Button type='submit' variant='primary' size='sm' disabled={sprintEditSaving || !sprintEditName.trim()}>
      {sprintEditSaving ? 'Saving…' : 'Save'}
    </Button>
    <Button type='button' variant='outline' size='sm' onClick={closeSprintEdit}>
      Cancel
    </Button>
  </div>
)

const SprintEditForm = ({
  form,
  sprintEditSaving,
  sprintEditError,
  saveSprintEdit,
  closeSprintEdit,
}: {
  form: SprintForm
  sprintEditSaving: boolean
  sprintEditError: string | undefined
  saveSprintEdit: (event: SubmitEvent<HTMLFormElement>) => void
  closeSprintEdit: () => void
}): JSX.Element => {
  const [goal, setGoal] = form.field('goal')
  const changeGoal = useSprintTextInput(setGoal)
  return (
    <form onSubmit={saveSprintEdit}>
      {String.isNonEmpty(sprintEditError ?? '') && (
        <p role='alert' className='text-danger-text text-sm mb-2'>
          {sprintEditError}
        </p>
      )}
      <div className='flex flex-col gap-3'>
        <SprintEditFields form={form} />
        {renderSprintEditGoal(goal, changeGoal)}
        {renderSprintEditActions(sprintEditSaving, form.values.name, closeSprintEdit)}
      </div>
    </form>
  )
}

interface SprintBannerViewProps {
  sprintDetail: SprintDetail
  openSprintEdit: () => void
  setFilterSprintId: Dispatch<SetStateAction<string>>
  issues: Issue[]
}

const SprintBannerView = ({
  sprintDetail,
  openSprintEdit,
  setFilterSprintId,
  issues,
}: SprintBannerViewProps): JSX.Element => {
  const clearSprint = useCallback((): void => {
    setFilterSprintId('')
  }, [setFilterSprintId])
  return (
    <>
      <div className='flex items-center gap-2 flex-wrap'>
        <span className='font-semibold text-text-base'>{sprintDetail.name}</span>
        <span
          className='text-[0.72rem] font-semibold px-2 py-0.5 rounded-full capitalize border'
          style={sprintStatusStyle(sprintDetail.status)}
        >
          {sprintDetail.status}
        </span>
        {Predicate.isTruthy(sprintDetail.startDate) ? (
          <span className='text-sm text-text-muted'>
            {formatUnixDate(sprintDetail.startDate)}
            {' – '}
            {Predicate.isTruthy(sprintDetail.endDate) ? formatUnixDate(sprintDetail.endDate) : 'ongoing'}
          </span>
        ) : (
          sprintDetail.startDate
        )}
        <button
          type='button'
          onClick={openSprintEdit}
          className={[
            'py-[0.2rem] px-2 rounded border border-border bg-bg text-text-muted cursor-pointer',
            'text-[0.78rem] hover:text-text-base',
          ].join(' ')}
        >
          Edit
        </button>
        <button
          type='button'
          onClick={clearSprint}
          className='ml-auto py-[0.2rem] px-2 rounded border border-border bg-bg text-text-muted cursor-pointer text-[0.78rem]'
        >
          ✕ Clear sprint
        </button>
      </div>
      {String.isNonEmpty(sprintDetail.goal ?? '') && (
        <p className='mt-1 text-sm text-text-muted m-0'>{sprintDetail.goal}</p>
      )}
      <SprintProgress issues={issues} />
    </>
  )
}

interface SprintBannerSectionProps {
  filterSprintId: string
  sprintDetail: SprintDetail | null
  setFilterSprintId: Dispatch<SetStateAction<string>>
  workspaceSlug?: string
  issues: Issue[]
}

/**
 * Display the selected sprint and manage its edit form.
 *
 * @param {SprintBannerSectionProps} props The selected sprint's details, filter controls, workspace, and issues.
 * @returns {false | JSX.Element} The sprint summary or editor, or false when the selection has no details.
 */
export const SprintBannerSection = ({
  filterSprintId,
  sprintDetail,
  setFilterSprintId,
  workspaceSlug,
  issues,
}: SprintBannerSectionProps): false | JSX.Element => {
  const [sprintEditing, setSprintEditing] = useState(false)
  const sprintForm = useIssueForm<typeof SprintFormSchema.Type>(
    {
      name: '',
      goal: '',
      status: 'planned',
      start: '',
      end: '',
    },
    SprintFormSchema,
  )
  const [sprintEditName, setSprintEditName] = sprintForm.field('name')
  const [sprintEditGoal, setSprintEditGoal] = sprintForm.field('goal')
  const [sprintEditStatus, setSprintEditStatus] = sprintForm.field('status')
  const [sprintEditStart, setSprintEditStart] = sprintForm.field('start')
  const [sprintEditEnd, setSprintEditEnd] = sprintForm.field('end')
  const [sprintEditSaving, setSprintEditSaving] = useState(false)
  const [sprintEditError, setSprintEditError] = useState<string>()

  const closeSprintEdit = useCallback(() => {
    setSprintEditing(false)
  }, [])

  // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- Editing must capture the current mutable form setters and sprint snapshot.
  const openSprintEdit = function openSprintEdit(): void {
    if (!sprintDetail) {
      return
    }
    setSprintEditName(sprintDetail.name)
    setSprintEditGoal(sprintDetail.goal ?? '')
    setSprintEditStatus(sprintDetail.status)
    setSprintEditStart(sprintDateInput(sprintDetail.startDate))
    setSprintEditEnd(sprintDateInput(sprintDetail.endDate))
    setSprintEditError(undefined)
    setSprintEditing(true)
  }

  const saveSprintEdit = async function saveSprintEdit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (!sprintDetail) {
      return
    }
    if (!(await sprintForm.validate())) {
      setSprintEditError('Enter a sprint name.')
      return
    }
    setSprintEditSaving(true)
    setSprintEditError(undefined)
    try {
      const body = {
        name: sprintEditName.trim(),
        // oxlint-disable-next-line unicorn/no-null -- The sprint patch clears a blank goal explicitly; omission retains the stored goal.
        goal: sprintEditGoal.trim() || null,
        status: sprintEditStatus,
        // oxlint-disable-next-line unicorn/no-null -- An explicit null clears the stored sprint start date.
        startDate: dateInputToUnix(sprintEditStart) ?? null,
        // oxlint-disable-next-line unicorn/no-null -- An explicit null clears the stored sprint end date.
        endDate: dateInputToUnix(sprintEditEnd) ?? null,
      }
      unwrapResult(await updateSprint({ sprintId: sprintDetail.id, workspaceSlug, patch: body }))

      closeSprintEdit()
    } catch (error) {
      setSprintEditError(globalThis.String(error))
    }
    setSprintEditSaving(false)
  }

  if (!filterSprintId || !sprintDetail) {
    return false
  }

  return (
    <div className='mb-4 px-[0.875rem] py-[0.625rem] bg-surface border border-border rounded-md'>
      {sprintEditing ? (
        <SprintEditForm
          form={sprintForm}
          sprintEditSaving={sprintEditSaving}
          sprintEditError={sprintEditError}
          closeSprintEdit={closeSprintEdit}
          saveSprintEdit={asyncEventHandler(saveSprintEdit)}
        />
      ) : (
        <SprintBannerView
          sprintDetail={sprintDetail}
          openSprintEdit={openSprintEdit}
          setFilterSprintId={setFilterSprintId}
          issues={issues}
        />
      )}
    </div>
  )
}
