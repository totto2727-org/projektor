import { ByteSize, Effect, Layer, Predicate, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { HttpRouter } from 'effect/http'
import { HttpApiBuilder } from 'effect/http-api'

import { HTTP_BAD_GATEWAY, HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { AttachmentsSchema } from '#contracts/web-schemas/issues.ts'
import {
  CommandIdSchema,
  CommandOkSchema,
  CreatedIssueSchema,
  CreatedLinkAttachmentSchema,
} from '#core/web/command-contract.ts'
import type { ProjectSummary, WorkspaceMembership } from '#core/web/scope.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'
import type { FunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import {
  AddCommentForm,
  CreateIssueForm,
  CreateUrlAttachmentForm,
  EditIssueForm,
  EditIssuePatch,
  HTTP_SEE_OTHER,
  issueWrites,
  RemoveAttachmentForm,
  UpdateAssigneeForm,
  UpdatePriorityForm,
  UpdateStatusForm,
} from './contract.ts'
import { issueHref, readIssue } from './data.ts'
import type { Issue, IssueLinkIdentity } from './data.ts'
import { workflowLocation } from './workflow.ts'

export const issueHeaders = { 'cache-control': 'private, no-store', 'referrer-policy': 'same-origin' }
type IssueCommand<A> = Effect.Effect<A, PageFailure, RequestServices>
type IssueFormTarget = Omit<typeof UpdateStatusForm.Type, 'statusId'>
type EditableField =
  | { statusId: string }
  | { assigneeId: string }
  | { clear: ['assigneeId'] }
  | Pick<typeof UpdatePriorityForm.Type, 'priority'>
  | typeof EditIssuePatch.Type
interface ProjectTarget {
  context: FunctionContext
  project: ProjectSummary
  workspace: WorkspaceMembership
}
type AuthorizedIssue = ProjectTarget & { issue: Issue }
export type IssueEditDraft = typeof EditIssueForm.Type
type DraftFailure = (
  failure: PageFailure,
  draft: IssueEditDraft,
  back: string,
) => Effect.Effect<HttpServerResponse.HttpServerResponse>

const formRequest = Effect.gen(function* () {
  const { request } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (contentType !== 'application/x-www-form-urlencoded') {
    yield* new ScopeError(HTTP_BAD_REQUEST, 'Submit the issue form from its page.')
  }
})
const MAX_ENCODED_FORM_KIB = 600
const formSize = ByteSize.kibibytes(MAX_ENCODED_FORM_KIB)
export const decodeIssueForm = <A, I extends Readonly<Record<string, string | undefined>>>(
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, PageFailure, RequestServices | HttpServerRequest.HttpServerRequest> => {
  const read = HttpServerRequest.schemaBodyUrlParams(schema).pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, formSize),
    Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Check the required issue form values and try again.')),
  )
  return Effect.andThen(formRequest, read)
}

const createForm = decodeIssueForm(CreateIssueForm)
const editForm = decodeIssueForm(EditIssueForm)
const statusForm = decodeIssueForm(UpdateStatusForm)
const priorityForm = decodeIssueForm(UpdatePriorityForm)
const assigneeForm = decodeIssueForm(UpdateAssigneeForm)
const commentForm = decodeIssueForm(AddCommentForm)
const urlAttachmentForm = decodeIssueForm(CreateUrlAttachmentForm)
const removeAttachmentForm = decodeIssueForm(RemoveAttachmentForm)

const resolvedProject = (input: { workspaceSlug: string; projectId: string }): IssueCommand<ProjectTarget> =>
  resolveFunctionContext(input, { requireWorkspace: true, requireProject: true }).pipe(
    Effect.flatMap((context) =>
      context.scope.selection.kind === 'project' && Predicate.isNullish(context.scope.selection.project.archived_at)
        ? Effect.succeed({
            context,
            project: context.scope.selection.project,
            workspace: context.scope.selection.workspace,
          })
        : Effect.fail(new ScopeError(HTTP_FORBIDDEN, 'Archived projects cannot be changed.')),
    ),
  )

const issueRedirect = (target: IssueLinkIdentity): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.redirect(issueHref(target), { status: HTTP_SEE_OTHER, headers: issueHeaders })

const create = Effect.gen(function* () {
  const form = yield* createForm
  const { context, project, workspace } = yield* resolvedProject(form)
  const { id, number } = yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(
      CreatedIssueSchema,
      core.webCreateIssue(proof, {
        projectId: project.id,
        title: form.title,
        body: isNonEmptyText(form.body) ? form.body : undefined,
      }),
    ),
  )
  return issueRedirect({ id, number, project_key: project.key, title: form.title, workspaceSlug: workspace.slug })
})

export const authorizedIssue = (input: IssueFormTarget): IssueCommand<AuthorizedIssue> =>
  Effect.gen(function* () {
    const { context, project, workspace } = yield* resolvedProject(input)
    const { core, request } = yield* RequestServices
    const issue = yield* readIssue(
      { core, request: browserRequest(request) },
      { workspace, projectId: project.id, identifier: input.issueId },
    )
    return { context, issue, workspace, project }
  })

const persistIssueUpdate = ({ context, issue }: AuthorizedIssue, patch: EditableField): IssueCommand<void> =>
  Effect.gen(function* () {
    const result = yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(CommandOkSchema, core.webUpdateIssue(proof, issue.id, patch)),
    )
    if (!result.ok) {
      yield* new ApiError({
        kind: 'schema',
        status: HTTP_BAD_GATEWAY,
        message: 'The issue change was not confirmed.',
      })
    }
  })

const validateEdit = Schema.decodeEffect(EditIssuePatch)
const submitIssueEdit = (
  showDraft: DraftFailure,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  PageFailure,
  RequestServices | HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const form = yield* editForm
    const authorized = yield* authorizedIssue(form)
    const { issue, workspace, project } = authorized
    const target = { ...issue, workspaceSlug: workspace.slug }
    const draft = {
      projectId: project.id,
      workspaceSlug: workspace.slug,
      issueId: issue.id,
      title: form.title,
      body: form.body,
    }
    const save = validateEdit(form).pipe(
      Effect.mapError(
        () =>
          new ScopeError(
            HTTP_BAD_REQUEST,
            'Enter a title and keep the title and description within their length limits.',
          ),
      ),
      Effect.tap((patch) => persistIssueUpdate(authorized, patch)),
    )
    return yield* Effect.matchEffect(save, {
      onFailure: (failure) => showDraft(failure, draft, issueHref(target)),
      onSuccess: (patch) => Effect.succeed(issueRedirect({ ...target, title: patch.title })),
    })
  })

const updateIssue = (
  input: IssueFormTarget,
  patch: EditableField,
): IssueCommand<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* () {
    const authorized = yield* authorizedIssue(input)
    yield* persistIssueUpdate(authorized, patch)
    const { issue, workspace } = authorized
    const { returnView, returnScope, projectId } = input
    if (returnView) {
      const href = workflowLocation(workspace.slug, returnView, returnScope === 'project' ? projectId : undefined)
      return HttpServerResponse.redirect(href, { status: HTTP_SEE_OTHER, headers: issueHeaders })
    }
    return issueRedirect({ ...issue, workspaceSlug: workspace.slug })
  })

const updateStatus = statusForm.pipe(Effect.flatMap((form) => updateIssue(form, { statusId: form.statusId })))
const updatePriority = priorityForm.pipe(Effect.flatMap((form) => updateIssue(form, { priority: form.priority })))
const updateAssignee = assigneeForm.pipe(
  Effect.flatMap((form) =>
    updateIssue(form, isNonEmptyText(form.assigneeId) ? { assigneeId: form.assigneeId } : { clear: ['assigneeId'] }),
  ),
)
const addComment = Effect.gen(function* () {
  const form = yield* commentForm
  const { context, issue, workspace } = yield* authorizedIssue(form)
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(CommandIdSchema, core.webAddComment(proof, { issueId: issue.id, body: form.body })),
  )
  return issueRedirect({ ...issue, workspaceSlug: workspace.slug })
})

const attachUrl = Effect.gen(function* () {
  const form = yield* urlAttachmentForm
  const { context, issue, workspace } = yield* authorizedIssue(form)
  if (form.url.protocol !== 'https:' && form.url.protocol !== 'http:') {
    return yield* new ScopeError(HTTP_BAD_REQUEST, 'Enter an HTTP or HTTPS URL.')
  }
  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(
      CreatedLinkAttachmentSchema,
      core.webCreateLinkAttachment(proof, {
        kind: 'url',
        entityType: 'issue',
        entityId: issue.id,
        url: form.url.href,
        label: form.label,
      }),
    ),
  )
  return issueRedirect({ ...issue, workspaceSlug: workspace.slug })
})

const removeAttachment = Effect.gen(function* () {
  const { attachmentId, ...identity } = yield* removeAttachmentForm
  const { context, issue, workspace, project } = yield* authorizedIssue(identity)
  yield* runBrowserCommand(context, ({ core, proof }) =>
    Effect.gen(function* () {
      const attachments = yield* coreResult(
        AttachmentsSchema,
        core.webIssueAttachments(proof.request, {
          workspaceId: workspace.id,
          identifier: issue.id,
          projectId: project.id,
        }),
      )
      if (!attachments.some(({ id }) => id === attachmentId)) {
        yield* new ScopeError(HTTP_NOT_FOUND, 'Attachment not found on this issue.')
      }
      const { ok } = yield* coreResult(CommandOkSchema, core.webDeleteStoredAttachment(proof, attachmentId))
      if (!ok) {
        yield* new ApiError({
          kind: 'schema',
          status: HTTP_BAD_GATEWAY,
          message: 'Removing the attachment was not confirmed.',
        })
      }
    }),
  )
  return issueRedirect({ ...issue, workspaceSlug: workspace.slug })
})

export const issueCommandRoutes = (
  report: (failure: PageFailure) => Effect.Effect<HttpServerResponse.HttpServerResponse>,
  showDraft: DraftFailure,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> => {
  const outcome = {
    onFailure: report,
    onSuccess: (
      response: HttpServerResponse.HttpServerResponse,
    ): Effect.Effect<HttpServerResponse.HttpServerResponse> => Effect.succeed(response),
  }
  const handlers = HttpApiBuilder.group(issueWrites, 'issueWrites', (group) =>
    group
      .handleRaw('create', () => Effect.matchEffect(create, outcome))
      .handleRaw('edit', () => Effect.matchEffect(submitIssueEdit(showDraft), outcome))
      .handleRaw('status', () => Effect.matchEffect(updateStatus, outcome))
      .handleRaw('priority', () => Effect.matchEffect(updatePriority, outcome))
      .handleRaw('assignee', () => Effect.matchEffect(updateAssignee, outcome))
      .handleRaw('comment', () => Effect.matchEffect(addComment, outcome))
      .handleRaw('attachUrl', () => Effect.matchEffect(attachUrl, outcome))
      .handleRaw('removeAttachment', () => Effect.matchEffect(removeAttachment, outcome)),
  )
  return HttpApiBuilder.layer(issueWrites).pipe(Layer.provide([handlers, HttpServer.layerServices]))
}
