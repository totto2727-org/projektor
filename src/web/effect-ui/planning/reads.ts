import { Effect, Schema } from 'effect'

import { HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import type { StatusesSchema, TaskTypeSchema } from '#contracts/web-schemas/issues.ts'
import { SprintSchema } from '#contracts/web-schemas/planning.ts'
import type { ProjectSummary, WorkspaceMembership } from '#core/web/scope.ts'
import { coreResult } from '@/core.ts'
import type { CoreResult } from '@/core.ts'
import { readIssueLookups } from '@/effect-ui/issues/data.ts'
import type { IssueInput } from '@/effect-ui/issues/data.ts'
import type { PageFailure } from '@/request.ts'
import { ScopeError } from '@/server/errors.ts'

const Sprints = Schema.Array(SprintSchema)
export const readSprints = (
  { core, request }: IssueInput,
  { workspace, project }: ProjectRead,
): CoreResult<typeof Sprints.Type> => coreResult(Sprints, core.webSprints(request, workspace.id, project.id))

interface ProjectRead {
  workspace: WorkspaceMembership
  project: ProjectSummary
}

export const readSprintInProject = (
  { core, request }: IssueInput,
  selection: ProjectRead,
  id: string,
): CoreResult<typeof SprintSchema.Type> =>
  coreResult(SprintSchema, core.webSprint(request, selection.workspace.id, id)).pipe(
    Effect.filterOrFail(
      (sprint) => sprint.projectId === selection.project.id,
      () => new ScopeError(HTTP_NOT_FOUND, 'Sprint not found in the selected project.'),
    ),
  )

interface EpicLookups {
  statuses: typeof StatusesSchema.Type
  epic: typeof TaskTypeSchema.Type | undefined
}

export const epicLookups = (
  input: IssueInput,
  workspace: WorkspaceMembership,
): Effect.Effect<EpicLookups, PageFailure> =>
  readIssueLookups(input, workspace).pipe(
    Effect.map(({ statuses, taskTypes }) => ({ statuses, epic: taskTypes.find((type) => type.key === 'epic') })),
  )
