import { ByteSize, DateTime, Effect, Predicate, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { HTTP_BAD_GATEWAY, HTTP_BAD_REQUEST, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { MAX_ISSUE_BODY_LENGTH } from '#contracts/issue-limits.ts'
import { formatUtcDatePrefix, MILLISECONDS_PER_SECOND } from '#contracts/time.ts'
import type { SprintSchema } from '#contracts/web-schemas/planning.ts'
import { CommandIdSchema, CommandOkSchema, CreatedIssueSchema } from '#core/web/command-contract.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { readIssue } from '@/effect-ui/issues/data.ts'
import type { IssueInput } from '@/effect-ui/issues/data.ts'
import { calendarTimestamp } from '@/features/planning/input-schemas.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import {
  CREATE_EPIC,
  CREATE_SPRINT,
  CreateEpic,
  CreateSprint,
  DELETE_SPRINT,
  DeleteSprint,
  EDIT_SPRINT,
  EditSprint,
  EPICS,
  MOVE_SPRINT_ISSUES,
  MoveSprint,
  planningHref,
  SEE_OTHER,
  SET_SPRINT_STATUS,
  SetSprintStatus,
  SPRINTS,
} from './contract.ts'
import type { PlanningScope } from './contract.ts'
import { privateHeaders, reportPlanning } from './frame.ts'
import type { NativeDocument, PlanningResponse, RouteLayer } from './frame.ts'
import { epicLookups, readSprintInProject } from './reads.ts'
import { planningWrite } from './scope.ts'

const formRequest = Effect.gen(function* () {
  const { request } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const [mediaType] = (request.headers.get('content-type') ?? '').split(';')
  if (mediaType.trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
    yield* new ScopeError(HTTP_BAD_REQUEST, 'Submit the planning form from its page.')
  }
})

const MAX_URL_ENCODING_PER_CHARACTER = 12
const FORM_OVERHEAD_BYTES = 10_000
const UTC_OFFSET_MINUTES = 0
const maxFormBytes = ByteSize.bytes(MAX_ISSUE_BODY_LENGTH * MAX_URL_ENCODING_PER_CHARACTER + FORM_OVERHEAD_BYTES)
type FormServices = RequestServices | HttpServerRequest.HttpServerRequest
// oxlint-disable-next-line rules/no-readonly -- This native HttpServerRequest codec constraint accepts immutable repeated fields.
const form = <A, I extends Readonly<Record<string, string | readonly string[] | undefined>>>(
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, PageFailure, FormServices> => {
  const decode = HttpServerRequest.schemaBodyUrlParams(schema).pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, maxFormBytes),
    Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Check the required planning form values and dates.')),
  )
  return Effect.andThen(formRequest, decode)
}

const redirect = (
  path: string,
  target: PlanningScope,
  extras?: Record<string, string>,
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.redirect(planningHref(path, target, extras), { status: SEE_OTHER, headers: privateHeaders })

const checkedUpdate = ({ ok }: typeof CommandOkSchema.Type): Effect.Effect<void, ApiError> =>
  ok
    ? Effect.void
    : Effect.fail(
        new ApiError({ kind: 'schema', status: HTTP_BAD_GATEWAY, message: 'The planning change was not confirmed.' }),
      )

const binding = RequestServices.pipe(Effect.map(({ core, request }) => ({ core, request: browserRequest(request) })))

const create = Effect.gen(function* () {
  const input = yield* form(CreateSprint)
  const { context, target } = yield* planningWrite(input)
  const { id } = yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(
      CommandIdSchema,
      core.webCreateSprint(proof, {
        projectId: target.projectId,
        name: input.name.trim(),
        goal: input.goal.trim() || undefined,
        startDate: calendarTimestamp(input.start, UTC_OFFSET_MINUTES),
        endDate: calendarTimestamp(input.end, UTC_OFFSET_MINUTES),
      }),
    ),
  )
  return redirect(SPRINTS, target, { sprintId: id })
})

type SprintWrite = Effect.Success<ReturnType<typeof planningWrite>> & {
  sprint: typeof SprintSchema.Type
  client: IssueInput
}
const targetSprint = (
  input: PlanningScope & { sprintId: string },
): Effect.Effect<SprintWrite, PageFailure, RequestServices> =>
  Effect.gen(function* () {
    const selection = yield* planningWrite(input)
    const client = yield* binding
    const sprint = yield* readSprintInProject(client, selection.selection, input.sprintId)
    return { ...selection, sprint, client }
  })

const editDate = (date: string, previous: number | null): number | undefined => {
  if (
    Predicate.isNotNullish(previous) &&
    date === formatUtcDatePrefix(DateTime.makeUnsafe(previous * MILLISECONDS_PER_SECOND))
  ) {
    return previous
  }
  return calendarTimestamp(date, UTC_OFFSET_MINUTES)
}

const edit = Effect.gen(function* () {
  const input = yield* form(EditSprint)
  const { context, target, sprint } = yield* targetSprint(input)
  const patch = {
    name: input.name.trim(),
    // oxlint-disable-next-line unicorn/no-null -- The Core sprint update uses null to clear the stored field.
    goal: input.goal.trim() || null,
    // oxlint-disable-next-line unicorn/no-null -- The Core sprint update uses null to clear the stored field.
    startDate: editDate(input.start, sprint.startDate) ?? null,
    // oxlint-disable-next-line unicorn/no-null -- The Core sprint update uses null to clear the stored field.
    endDate: editDate(input.end, sprint.endDate) ?? null,
  }
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(CommandOkSchema, core.webUpdateSprint(proof, sprint.id, patch)),
  ).pipe(Effect.flatMap(checkedUpdate))
  return redirect(SPRINTS, target, { sprintId: sprint.id })
})

const status = Effect.gen(function* () {
  const input = yield* form(SetSprintStatus)
  const { context, target, sprint } = yield* targetSprint(input)
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(CommandOkSchema, core.webUpdateSprint(proof, sprint.id, { status: input.status })),
  ).pipe(Effect.flatMap(checkedUpdate))
  return redirect(SPRINTS, target, { sprintId: sprint.id })
})

const remove = Effect.gen(function* () {
  const input = yield* form(DeleteSprint)
  const { context, target, sprint } = yield* targetSprint(input)
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(CommandOkSchema, core.webDeleteSprint(proof, sprint.id)),
  ).pipe(Effect.flatMap(checkedUpdate))
  return redirect(SPRINTS, target)
})

const MoveResult = Schema.Struct({ ok: Schema.Boolean, count: Schema.Number })
const move = Effect.gen(function* () {
  const input = yield* form(MoveSprint)
  const { client, context, selection, sprint, target } = yield* targetSprint(input)
  const destination = yield* readSprintInProject(client, selection, input.targetId)
  if (destination.status === 'completed') {
    return yield* new ScopeError(HTTP_NOT_FOUND, 'Choose an available sprint in the selected project.')
  }
  const issueIds = [...new Set(input.issueIds)]
  const issues = yield* Effect.forEach(
    issueIds,
    (identifier) =>
      readIssue(client, {
        workspace: selection.workspace,
        projectId: target.projectId,
        identifier,
      }),
    { concurrency: 4 },
  )
  if (issues.some((issue) => issue.sprint_id !== sprint.id)) {
    return yield* new ScopeError(HTTP_NOT_FOUND, 'An issue is no longer in the selected sprint.')
  }
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(MoveResult, core.webMoveSprintIssues(proof, { sprintId: destination.id, issueIds })),
  ).pipe(Effect.flatMap(checkedUpdate))
  return redirect(SPRINTS, target, { sprintId: sprint.id })
})

const createEpic = Effect.gen(function* () {
  const input = yield* form(CreateEpic)
  const { context, target, selection } = yield* planningWrite(input)
  const client = yield* binding
  const { epic } = yield* epicLookups(client, selection.workspace)
  if (Predicate.isNullish(epic)) {
    return yield* new ScopeError(HTTP_NOT_FOUND, 'The selected workspace does not have an epic issue type.')
  }
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(
      CreatedIssueSchema,
      core.webCreateIssue(proof, {
        projectId: target.projectId,
        typeId: epic.id,
        title: input.title,
        body: input.body || undefined,
      }),
    ),
  )
  return redirect(EPICS, target)
})

type FormHandler = Effect.Effect<HttpServerResponse.HttpServerResponse, PageFailure, FormServices>
const formResponse = (
  onFailure: (error: PageFailure) => PlanningResponse<RequestServices>,
  handler: FormHandler,
): PlanningResponse<FormServices> => Effect.matchEffect(handler, { onFailure, onSuccess: Effect.succeed })

export const planningCommands = (document: NativeDocument): RouteLayer => {
  const sprint = reportPlanning(document, SPRINTS)
  const epic = reportPlanning(document, EPICS)
  return HttpRouter.addAll([
    HttpRouter.route('POST', CREATE_SPRINT, formResponse(sprint, create)),
    HttpRouter.route('POST', EDIT_SPRINT, formResponse(sprint, edit)),
    HttpRouter.route('POST', SET_SPRINT_STATUS, formResponse(sprint, status)),
    HttpRouter.route('POST', DELETE_SPRINT, formResponse(sprint, remove)),
    HttpRouter.route('POST', MOVE_SPRINT_ISSUES, formResponse(sprint, move)),
    HttpRouter.route('POST', CREATE_EPIC, formResponse(epic, createEpic)),
  ])
}
