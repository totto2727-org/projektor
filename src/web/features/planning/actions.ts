'use server'

import { Predicate, Effect, Schema } from 'effect'

import { HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { EFFRONT } from '@/effront.ts'
import { readDataIssue, readSprint } from '@/features/issues/data.ts'
import { actionFailure } from '@/function-result.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand as runCommand } from '@/server/browser-command.ts'
import { checkedPageRead, requireDataProject, requireDataWorkspace } from '@/server/data-context.ts'
import { ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { sprintCommands } from './data.ts'
import {
  CreateSprintInputSchema,
  calendarTimestamp,
  EditSprintInputSchema,
  MoveSprintIssuesSchema,
  SprintIdentitySchema,
  SprintStatusInputSchema,
} from './input-schemas.ts'

const sprintInProject = function sprintInProject(
  scope: RequestScope,
  selection: Extract<RequestScope['selection'], { kind: 'project' }>,
  sprintId: string,
): ReturnType<typeof readSprint> {
  return Effect.gen(function* () {
    const { workspace, project } = selection
    yield* checkedPageRead(() => {
      requireDataWorkspace(scope, workspace.id)
      requireDataProject(scope, project.id, workspace.id)
    })
    const sprint = yield* readSprint(workspace.id, sprintId)
    if (sprint.projectId !== project.id) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Sprint not found in the selected project.')
    }
    return sprint
  })
}

export const createSprint = EFFRONT.ServerFn.make({
  handler: (_previous, input) =>
    Effect.gen(function* () {
      const services = yield* RequestServices
      return yield* Effect.gen(function* () {
        yield* checkSameOriginMutation(services.request)
        const context = yield* resolveFunctionContext(input, { requireProject: true })
        if (context.scope.selection.kind !== 'project') {
          return yield* new ScopeError(HTTP_NOT_FOUND, 'Select an accessible project.')
        }
        const { project } = context.scope.selection
        const startDate = calendarTimestamp(input.start, input.startOffset)
        const endDate = calendarTimestamp(input.end, input.endOffset)
        const value = yield* runCommand(context, (ctx) =>
          sprintCommands.createSprint(ctx, {
            projectId: project.id,
            name: input.name.trim(),
            ...(input.goal.trim() ? { goal: input.goal.trim() } : {}),
            ...(Predicate.isNullish(startDate) ? {} : { startDate }),
            ...(Predicate.isNullish(endDate) ? {} : { endDate }),
          }),
        )
        return { ok: true as const, value }
      }).pipe(
        Effect.catchTags({
          ApiError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
          ScopeError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
        }),
        Effect.ensuring(services.invalidate),
      )
    }),
  input: [Schema.Unknown, Schema.fromFormData(Schema.toCodecStringTree(CreateSprintInputSchema))] as const,
})
export const editSprint = EFFRONT.ServerFn.make({
  handler: (_previous, input) =>
    Effect.gen(function* () {
      const services = yield* RequestServices
      return yield* Effect.gen(function* () {
        yield* checkSameOriginMutation(services.request)
        const context = yield* resolveFunctionContext(input, { requireProject: true })
        const { selection } = context.scope
        if (selection.kind !== 'project') {
          return yield* new ScopeError(HTTP_NOT_FOUND, 'Select an accessible project.')
        }
        yield* sprintInProject(context.scope, selection, input.sprintId)
        const value = yield* runCommand(context, (ctx) =>
          sprintCommands.updateSprint(ctx, input.sprintId, {
            name: input.name.trim(),
            // oxlint-disable-next-line unicorn/no-null -- The update command requires explicit null to clear the stored field; omission retains its value.
            goal: input.goal.trim() || null,
            // oxlint-disable-next-line unicorn/no-null -- The update command requires explicit null to clear the stored field; omission retains its value.
            startDate: calendarTimestamp(input.start, input.startOffset) ?? null,
            // oxlint-disable-next-line unicorn/no-null -- The update command requires explicit null to clear the stored field; omission retains its value.
            endDate: calendarTimestamp(input.end, input.endOffset) ?? null,
          }),
        ).pipe(Effect.map(() => ({ ok: true as const })))
        return { ok: true as const, value }
      }).pipe(
        Effect.catchTags({
          ApiError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
          ScopeError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
        }),
        Effect.ensuring(services.invalidate),
      )
    }),
  input: [Schema.Unknown, Schema.fromFormData(Schema.toCodecStringTree(EditSprintInputSchema))] as const,
})
export const setSprintStatus = EFFRONT.ServerFn.make({
  handler: (input) =>
    Effect.gen(function* () {
      const services = yield* RequestServices
      return yield* Effect.gen(function* () {
        yield* checkSameOriginMutation(services.request)
        const context = yield* resolveFunctionContext(input, { requireProject: true })
        const { selection } = context.scope
        if (selection.kind !== 'project') {
          return yield* new ScopeError(HTTP_NOT_FOUND, 'Select an accessible project.')
        }
        yield* sprintInProject(context.scope, selection, input.sprintId)
        const value = yield* runCommand(context, (ctx) =>
          sprintCommands.updateSprint(ctx, input.sprintId, { status: input.status }),
        ).pipe(Effect.map(() => ({ ok: true as const })))
        return { ok: true as const, value }
      }).pipe(
        Effect.catchTags({
          ApiError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
          ScopeError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
        }),
        Effect.ensuring(services.invalidate),
      )
    }),
  input: SprintStatusInputSchema,
})
export const archiveSprint = EFFRONT.ServerFn.make({
  handler: (input) =>
    Effect.gen(function* () {
      const services = yield* RequestServices
      return yield* Effect.gen(function* () {
        yield* checkSameOriginMutation(services.request)
        const context = yield* resolveFunctionContext(input, { requireProject: true })
        const { selection } = context.scope
        if (selection.kind !== 'project') {
          return yield* new ScopeError(HTTP_NOT_FOUND, 'Select an accessible project.')
        }
        yield* sprintInProject(context.scope, selection, input.sprintId)
        const value = yield* runCommand(context, (ctx) => sprintCommands.deleteSprint(ctx, input.sprintId)).pipe(
          Effect.map(() => ({ ok: true as const })),
        )
        return { ok: true as const, value }
      }).pipe(
        Effect.catchTags({
          ApiError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
          ScopeError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
        }),
        Effect.ensuring(services.invalidate),
      )
    }),
  input: SprintIdentitySchema,
})
export const moveSprintIssues = EFFRONT.ServerFn.make({
  handler: (input) =>
    Effect.gen(function* () {
      const services = yield* RequestServices
      return yield* Effect.gen(function* () {
        yield* checkSameOriginMutation(services.request)
        const context = yield* resolveFunctionContext(input, { requireProject: true })
        const { selection } = context.scope
        if (selection.kind !== 'project') {
          return yield* new ScopeError(HTTP_NOT_FOUND, 'Select an accessible project.')
        }
        const { project, workspace } = selection
        const [source, target] = yield* Effect.all(
          [
            sprintInProject(context.scope, selection, input.sprintId),
            sprintInProject(context.scope, selection, input.targetId),
          ],
          { concurrency: 2 },
        )
        if (source.projectId !== project.id || target.projectId !== project.id || target.status === 'completed') {
          return yield* new ScopeError(HTTP_NOT_FOUND, 'Choose an available sprint in the selected project.')
        }
        const issues = yield* Effect.all(
          input.issueIds.map((id) => readDataIssue(workspace.id, id, project.id)),
          { concurrency: 4 },
        )
        if (issues.some((issue) => issue.project_id !== project.id || issue.sprint_id !== source.id)) {
          return yield* new ScopeError(HTTP_NOT_FOUND, 'An issue is no longer in the selected sprint.')
        }
        const value = yield* runCommand(context, (ctx) =>
          sprintCommands.moveIssuesToSprint(ctx, { sprintId: target.id, issueIds: [...new Set(input.issueIds)] }),
        ).pipe(Effect.map(({ count }) => ({ ok: true as const, count })))
        return { ok: true as const, value }
      }).pipe(
        Effect.catchTags({
          ApiError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
          ScopeError: (error) => Effect.succeed(actionFailure(error.status, error.message)),
        }),
        Effect.ensuring(services.invalidate),
      )
    }),
  input: MoveSprintIssuesSchema,
})
