'use client'

import { Array, Predicate } from 'effect'
import { useCallback, useMemo, useState } from 'react'
import type { JSX } from 'react'

import { hasSingleItem } from '#contracts/item-count.ts'
import { unwrapResult } from '@/client/functions.ts'
import { Button } from '@/components/ui/button.tsx'

import { setSprintStatus } from './actions.ts'
import { formatUnixDate, issueHref, sumStoryPoints } from './helpers.ts'
import type { SprintListMode } from './input-schemas.ts'
import { SprintForm } from './sprint-form.tsx'
import { SprintRow } from './sprint-row.tsx'
import type { ProjectIdentity, Sprint, SprintIssue } from './types.ts'

const TAB_LABEL_REMAINDER_START = 1
const VELOCITY_HISTORY_START = -6
const NO_STORY_POINTS = 0
const MIN_POINT_AXIS_MAX = 1
const BAR_AREA_HEIGHT_PX = 100
const ZERO_BAR_HEIGHT_PX = 0
const MIN_VISIBLE_BAR_HEIGHT_PX = 2
const EMPTY_SPRINT_ISSUES: SprintIssue[] = []

const CompletionSummaryPanel = ({
  summary,
  workspaceSlug,
  onClose,
}: {
  summary: { sprint: Sprint; issues: SprintIssue[] }
  workspaceSlug: string
  onClose: () => void
}): JSX.Element => {
  const { sprint, issues } = summary
  const done = issues.filter((issue) => issue.status_category === 'done')
  const totalSP = sumStoryPoints(issues)
  const doneSP = sumStoryPoints(done)
  const renderCompletionTotals = (): JSX.Element => (
    <div className='flex gap-6 mb-4 text-sm flex-wrap'>
      <div>
        <span className='text-text-muted'>Issues:</span>{' '}
        <strong className='text-text-base'>
          {done.length}/{issues.length}
        </strong>
      </div>
      {totalSP > NO_STORY_POINTS && (
        <div>
          <span className='text-text-muted'>Story points:</span>{' '}
          <strong className='text-text-base'>
            {doneSP}/{totalSP}
          </strong>
        </div>
      )}
    </div>
  )
  const renderCompletedIssueLinks = (): JSX.Element[] =>
    done.map((issue) => (
      <li key={issue.id}>
        <a href={issueHref(issue, workspaceSlug)} className='text-sm text-accent no-underline hover:underline'>
          {issue.title}
        </a>
      </li>
    ))
  return (
    <div className='mb-6 px-5 py-4 bg-success-bg border border-success-border rounded-lg'>
      <div className='flex justify-between items-start mb-3'>
        <h3 className='m-0 text-base font-semibold text-text-base'>Sprint complete: {sprint.name}</h3>
        <button type='button' className='text-sm text-text-muted hover:text-text-base' onClick={onClose}>
          Close
        </button>
      </div>
      {(Predicate.isNotNullish(sprint.startDate) || Predicate.isNotNullish(sprint.endDate)) && (
        <p className='text-sm text-text-muted m-0 mb-3'>
          {formatUnixDate(sprint.startDate)} – {formatUnixDate(sprint.endDate)}
        </p>
      )}
      {renderCompletionTotals()}
      {Array.isArrayNonEmpty(done) && (
        <div>
          <p className='m-0 mb-2 text-[0.78rem] font-semibold text-text-muted uppercase tracking-[0.04em]'>
            Completed issues
          </p>
          <ul className='m-0 p-0 list-none flex flex-col gap-1'>{renderCompletedIssueLinks()}</ul>
        </div>
      )}
    </div>
  )
}

const renderVelocityLegend = function renderVelocityLegend(): JSX.Element {
  return (
    <div className='mt-3 flex gap-4 text-xs text-text-muted'>
      <span className='inline-flex items-center gap-1'>
        <span className='inline-block w-3 h-2 rounded-xs bg-status-done opacity-80' />
        Completed SP
      </span>
      <span className='inline-flex items-center gap-1'>
        <span className='inline-block w-3 h-2 rounded-xs bg-velocity-bar-bg' />
        Total SP
      </span>
    </div>
  )
}

const VelocityChart = ({ sprints, issues }: { sprints: Readonly<Sprint[]>; issues: SprintIssue[] }): JSX.Element => {
  const bars = useMemo(() => {
    const totals = sprints.map((sprint) => {
      const rows = issues.filter((issue) => issue.sprint_id === sprint.id)
      return {
        sprint,
        pointsCompleted: sumStoryPoints(rows.filter((issue) => issue.status_category === 'done')),
        pointsTotal: sumStoryPoints(rows),
      }
    })
    const max = Math.max(MIN_POINT_AXIS_MAX, ...totals.map((row) => row.pointsTotal))
    return totals.map(({ sprint, pointsCompleted, pointsTotal }) => {
      const totalH = Math.round((pointsTotal / max) * BAR_AREA_HEIGHT_PX)
      const doneH =
        totalH > ZERO_BAR_HEIGHT_PX ? Math.round((pointsCompleted / pointsTotal) * totalH) : ZERO_BAR_HEIGHT_PX
      return {
        sprint,
        pointsCompleted,
        pointsTotal,
        totalStyle: { height: `${Math.max(totalH, MIN_VISIBLE_BAR_HEIGHT_PX)}px` },
        doneStyle: doneH > ZERO_BAR_HEIGHT_PX ? { height: `${doneH}px` } : undefined,
      }
    })
  }, [sprints, issues])
  const renderVelocityBars = (): JSX.Element[] =>
    bars.map(({ sprint, pointsCompleted, pointsTotal, totalStyle, doneStyle }) => (
      <div key={sprint.id} className='flex-1 flex flex-col items-center justify-end min-w-0 h-[148px]'>
        <div className='text-[0.7rem] font-semibold text-text-base mb-1'>
          {pointsCompleted}
          {pointsTotal > NO_STORY_POINTS && pointsCompleted !== pointsTotal && (
            <span className='font-normal text-text-muted'>/{pointsTotal}</span>
          )}
        </div>
        <div className='relative w-full rounded-t bg-velocity-bar-bg' style={totalStyle}>
          {doneStyle && (
            <div className='absolute bottom-0 left-0 right-0 rounded-t bg-status-done opacity-80' style={doneStyle} />
          )}
        </div>
        <div className='mt-1 text-[0.65rem] text-text-muted truncate w-full text-center leading-tight px-1'>
          {sprint.name}
        </div>
      </div>
    ))
  return (
    <div className='mt-8 p-5 bg-surface border border-border rounded-lg'>
      <h2 className='m-0 mb-4 text-base font-semibold text-text-base'>Velocity</h2>
      <div>
        <div className='flex items-end gap-2 h-[148px]'>{renderVelocityBars()}</div>
        {renderVelocityLegend()}
      </div>
    </div>
  )
}
const renderSprintHeading = function renderSprintHeading(
  project: ProjectIdentity | undefined,
  scopeQuery: URLSearchParams,
): JSX.Element {
  return (
    <>
      {project && (
        <nav className='text-sm text-text-muted mb-2'>
          <a href='/' className='text-text-muted no-underline'>
            Projects
          </a>
          <span className='mx-[0.375rem]'>/</span>
          <a href={`/projects/view?${scopeQuery}`} className='text-text-muted no-underline'>
            {project.name}
          </a>
          <span className='mx-[0.375rem]'>/</span>Sprints
        </nav>
      )}
      <div className='flex items-center gap-3 mb-5'>
        <h1 className='m-0 text-2xl font-bold text-text-base'>Sprints</h1>
        {project && (
          <span className='font-mono text-xs px-2 py-[0.125rem] rounded bg-surface border border-border text-text-muted'>
            {project.key}
          </span>
        )}
      </div>
    </>
  )
}

const renderSprintStatusViews = function renderSprintStatusViews(
  projectId: string,
  workspaceSlug: string,
  mode: SprintListMode,
): JSX.Element {
  return (
    <nav className='flex flex-wrap gap-2 mb-4 border-0 p-0' aria-label='Sprint status views'>
      {(['all', 'planned', 'active', 'completed'] as const).map((value) => (
        <Button
          key={value}
          as='a'
          href={`/sprints?${new URLSearchParams({ projectId, workspace: workspaceSlug, status: value })}`}
          size='sm'
          variant={mode === value ? 'primary' : 'outline'}
          aria-current={mode === value ? 'page' : undefined}
        >
          {value === 'completed' ? 'History' : value[0].toUpperCase() + value.slice(TAB_LABEL_REMAINDER_START)}
        </Button>
      ))}
    </nav>
  )
}

const renderSprintCreation = function renderSprintCreation({
  active,
  workspaceSlug,
  projectId,
  onClose,
}: {
  active: Sprint[]
  workspaceSlug: string
  projectId: string
  onClose: () => void
}): JSX.Element {
  return (
    <div className='mb-6 px-5 py-4 bg-surface border border-border rounded-lg'>
      <h3 className='m-0 mb-4 text-base font-semibold text-text-base'>New sprint</h3>
      {Array.isArrayNonEmpty(active) && (
        <div
          role='alert'
          className='mb-[0.875rem] px-3 py-2 bg-danger-bg border border-danger-border rounded text-[0.8rem] text-danger-text'
        >
          A sprint is already active. Only one sprint can be active at a time. The backend will reject activating a
          second one.
        </div>
      )}
      <SprintForm
        id='spr'
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        onClose={onClose}
        submitLabel='Create sprint'
      />
    </div>
  )
}

const renderSprintListControls = function renderSprintListControls(
  allSprints: Readonly<Sprint[]>,
  showCreate: boolean,
  onCreate: () => void,
): JSX.Element {
  return (
    <div className='flex justify-between items-center mb-4'>
      <p className='m-0 text-sm text-text-muted'>
        {allSprints.length} sprint{hasSingleItem(allSprints) ? '' : 's'}
      </p>
      {!showCreate && (
        <Button variant='primary' size='sm' onClick={onCreate}>
          + New sprint
        </Button>
      )}
    </div>
  )
}

interface SprintManagerProps {
  projectId: string
  workspaceSlug: string
  initialSprints: Readonly<Sprint[]>
  initialIssues?: SprintIssue[]
  /** Full canonical context for activation, moves and velocity, not list selection. */
  allSprints?: Readonly<Sprint[]>
  mode?: SprintListMode
  project?: ProjectIdentity
}

const renderActiveSprintNotice = function renderActiveSprintNotice(
  active: Sprint[],
  showCreate: boolean,
): JSX.Element | undefined {
  if (Array.isArrayEmpty(active) || showCreate) {
    return undefined
  }
  return (
    <output className='block mb-4 px-[0.875rem] py-[0.625rem] bg-sprint-notice-bg border border-sprint-notice-border rounded-md text-sm text-status-in-progress'>
      Sprint <strong>{active[0].name}</strong> is currently active.
    </output>
  )
}

const renderEmptySprintList = function renderEmptySprintList(mode: SprintListMode): JSX.Element {
  return (
    <div className='p-8 text-center text-text-muted bg-surface rounded-lg border border-border'>
      <p className='m-0 mb-2'>{mode === 'all' ? 'No sprints yet.' : `No ${mode} sprints.`}</p>
      <p className='m-0 text-sm'>Create a sprint to organise issues into time-boxed iterations.</p>
    </div>
  )
}

const useSprintCompletion = (
  issues: SprintIssue[],
  projectId: string,
  workspaceSlug: string,
): {
  completeId: string | undefined
  completing: boolean
  completeError: string | undefined
  summary: { sprint: Sprint; issues: SprintIssue[] } | undefined
  confirmCompletion: (sprint: Sprint) => void
  startCompletion: (id: string) => void
  cancelCompletion: () => void
  closeSummary: () => void
} => {
  const [completeId, setCompleteId] = useState<string>()
  const [completing, setCompleting] = useState(false)
  const [completeError, setCompleteError] = useState<string>()
  const [summary, setSummary] = useState<{ sprint: Sprint; issues: SprintIssue[] }>()
  const complete = useCallback(
    async (sprint: Sprint): Promise<void> => {
      if (completing) {
        return
      }
      setCompleting(true)
      setCompleteError(undefined)
      // Snapshot the SSR issues before the mutation refresh, as in the original summary.
      const completedIssues = issues.filter((issue) => issue.sprint_id === sprint.id)
      try {
        unwrapResult(
          await setSprintStatus({
            workspaceSlug,
            projectId,
            sprintId: sprint.id,
            status: 'completed',
          }),
        )
        setCompleteId(undefined)
        setSummary({ sprint, issues: completedIssues })
      } catch (error) {
        setCompleteError(globalThis.String(error))
      }
      setCompleting(false)
    },
    [completing, issues, projectId, workspaceSlug],
  )
  const confirmCompletion = useCallback(
    (sprint: Sprint) => {
      void complete(sprint)
    },
    [complete],
  )
  const startCompletion = useCallback((id: string) => {
    setCompleteId(id)
    setCompleteError(undefined)
  }, [])
  const cancelCompletion = useCallback(() => {
    setCompleteId(undefined)
  }, [])
  const closeSummary = useCallback(() => {
    setSummary(undefined)
  }, [])
  return {
    completeId,
    completing,
    completeError,
    summary,
    confirmCompletion,
    startCompletion,
    cancelCompletion,
    closeSummary,
  }
}

/**
 * Data stays prop-owned. A same-URL server refresh changes the list, not an open draft.
 *
 * @param {{ projectId: string; workspaceSlug: string; initialSprints: Readonly<Sprint[]>; initialIssues?: SprintIssue[]; allSprints?: Readonly<Sprint[]>; mode?: SprintListMode; project?: ProjectIdentity }} props The project scope and server-supplied sprint list, canonical sprints, and issues.
 * @returns {JSX.Element} The sprint list and its creation, editing, and issue controls.
 */
export const SprintManager = ({
  projectId,
  workspaceSlug,
  initialSprints: sprints,
  initialIssues: issues = EMPTY_SPRINT_ISSUES,
  allSprints = sprints,
  mode = 'all',
  project,
}: SprintManagerProps): JSX.Element => {
  const [showCreate, setShowCreate] = useState(false)
  const active = allSprints.filter((sprint) => sprint.status === 'active')
  const completed = useMemo(
    () => allSprints.filter((sprint) => sprint.status === 'completed').slice(VELOCITY_HISTORY_START),
    [allSprints],
  )
  const {
    completeId,
    completing,
    completeError,
    summary,
    confirmCompletion,
    startCompletion,
    cancelCompletion,
    closeSummary,
  } = useSprintCompletion(issues, projectId, workspaceSlug)
  const scopeQuery = new URLSearchParams({ projectId, workspace: workspaceSlug })
  return (
    <div>
      {renderSprintHeading(project, scopeQuery)}
      {summary && <CompletionSummaryPanel summary={summary} workspaceSlug={workspaceSlug} onClose={closeSummary} />}
      {renderActiveSprintNotice(active, showCreate)}
      {renderSprintListControls(allSprints, showCreate, () => {
        setShowCreate(true)
      })}
      {showCreate &&
        renderSprintCreation({
          active,
          workspaceSlug,
          projectId,
          onClose: () => {
            setShowCreate(false)
          },
        })}
      {renderSprintStatusViews(projectId, workspaceSlug, mode)}
      {Array.isReadonlyArrayEmpty(sprints)
        ? renderEmptySprintList(mode)
        : sprints.map((sprint) => (
            <SprintRow
              key={sprint.id}
              sprint={sprint}
              sprints={allSprints}
              issues={issues}
              workspaceSlug={workspaceSlug}
              projectId={projectId}
              completeId={completeId}
              completing={completing}
              completeError={completeError}
              onStartComplete={startCompletion}
              onConfirmComplete={confirmCompletion}
              onCancelComplete={cancelCompletion}
            />
          ))}
      {Array.isArrayNonEmpty(completed) && <VelocityChart sprints={completed} issues={issues} />}
    </div>
  )
}
