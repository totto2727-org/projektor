import { ByteSize, Effect } from 'effect'
import type { Layer } from 'effect'
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'

import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { Converted, FeedbackIndexSchema, Ok } from '#contracts/web-schemas/feedback.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'

import { convertSelected, reviewSelected } from './batch-actions.ts'
import {
  FEEDBACK_BATCH_CONVERT_PATH,
  FEEDBACK_BATCH_REVIEW_PATH,
  FEEDBACK_CONVERT_PATH,
  FEEDBACK_DETAIL_PATH,
  FEEDBACK_PATH,
  FEEDBACK_CREATE_SOURCE_PATH,
  FEEDBACK_MANAGE_SOURCE_PATH,
  FEEDBACK_REVIEW_PATH,
  FeedbackForm,
  HTTP_SEE_OTHER,
  feedbackHref,
  linkedIssueHref,
  sourcePath,
} from './contract.ts'
import { canManageFeedback, hasInteractiveSession, readSource, requireManager } from './data.ts'
import { FeedbackDetailPage } from './detail-page.ts'
import { requireFormMutation } from './form.ts'
import { FeedbackIndexPage, PickFeedbackProject } from './index-page.ts'
import { HEADERS, render, renderOptions, withReport } from './response.ts'
import type { Document, FeedbackHandler } from './response.ts'
import { createSource, manageSource } from './source-actions.ts'

const MAX_FORM_BODY_KIB = 2
const MAX_FORM_BODY = ByteSize.kibibytes(MAX_FORM_BODY_KIB)

const index = (document: Document): FeedbackHandler =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope({ requireProject: true })
    const { selection } = scope
    if (selection.kind !== 'project') {
      const manageable = new Set(scope.workspaces.filter(canManageFeedback).map(({ id }) => id))
      const projects = scope.projects
        .filter(({ workspace_id }) => manageable.has(workspace_id))
        .map((project) => ({
          workspaceSlug: project.workspace_slug,
          projectId: project.id,
          name: project.name,
          workspaceName: project.workspace_name,
        }))
      const page = yield* HtmlServer.renderToHtml(PickFeedbackProject, { projects }, renderOptions)
      return yield* render(document, page)
    }
    yield* requireManager(selection.workspace)
    const project = { workspaceSlug: selection.workspace.slug, projectId: selection.project.id }
    const data = yield* coreResult(
      FeedbackIndexSchema,
      services.core.webFeedbackIndex(browserRequest(services.request), selection.workspace.id, project.projectId),
    )
    const canManage = hasInteractiveSession(scope)
    const page = yield* HtmlServer.renderToHtml(FeedbackIndexPage, { project, ...data, canManage }, renderOptions)
    return yield* render(document, page, { nativeForms: canManage })
  })

const detail = (document: Document, sourceId: string): FeedbackHandler =>
  Effect.gen(function* () {
    const { url } = yield* RequestServices
    const { data, project, scope } = yield* readSource(sourceId, url.searchParams.get('status') ?? '')
    const canTriage = hasInteractiveSession(scope)
    const page = yield* HtmlServer.renderToHtml(
      FeedbackDetailPage,
      {
        project,
        source: data.source,
        sources: data.sources,
        rows: data.rows,
        ...(data.summary ? { summary: data.summary } : undefined),
        status: data.status,
        canTriage,
      },
      renderOptions,
    )
    return yield* render(document, page, { nativeForms: canTriage })
  })

const readForm = HttpServerRequest.schemaBodyUrlParams(FeedbackForm).pipe(
  Effect.provideService(HttpIncomingMessage.MaxBodySize, MAX_FORM_BODY),
  Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Select a feedback submission from this page.')),
)

const triage = (sourceId: string, operation: 'review' | 'convert'): FeedbackHandler =>
  Effect.gen(function* () {
    yield* requireFormMutation
    const { feedbackId } = yield* readForm
    const { data, project } = yield* readSource(sourceId, '')
    const row = data.rows.find((item) => item.id === feedbackId)
    if (!row) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Feedback submission not found.')
    }
    if (row.status === 'actioned' || isNonEmptyText(row.linkedIssueId)) {
      return yield* new ApiError({
        kind: 'request',
        status: HTTP_CONFLICT,
        message: 'This feedback submission is already linked to an issue.',
      })
    }
    const context = yield* resolveFunctionContext(project, { requireProject: true })
    const returnTo = feedbackHref(project, sourcePath(sourceId))
    const target =
      operation === 'review'
        ? yield* runBrowserCommand(context, ({ core, proof }) =>
            coreResult(
              Ok,
              core.webUpdateFeedbackStatus(proof, { feedbackId, projectId: project.projectId, status: 'reviewed' }),
            ).pipe(Effect.as(returnTo)),
          )
        : yield* runBrowserCommand(context, ({ core, proof }) =>
            coreResult(Converted, core.webConvertFeedback(proof, { feedbackId, projectId: project.projectId })).pipe(
              Effect.map(({ id }) => linkedIssueHref(project, id)),
            ),
          )
    return HttpServerResponse.redirect(target, { status: HTTP_SEE_OTHER, headers: HEADERS })
  })

/**
 * Register Feedback's native pages and forms with request-local browser scope.
 *
 * @param {Document} document The Effect UI Vite document renderer.
 * @returns {Layer.Layer} The Feedback route registration layer.
 */
export const feedbackRoutes = (
  document: Document,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request.From<'Requires', RequestServices>> => {
  const readIndex = withReport(document, index(document))
  const create = withReport(document, createSource(document))
  return HttpRouter.addAll([
    HttpRouter.route('GET', FEEDBACK_PATH, readIndex),
    HttpRouter.route('POST', FEEDBACK_CREATE_SOURCE_PATH, create),
    HttpRouter.route(
      'POST',
      FEEDBACK_MANAGE_SOURCE_PATH,
      Effect.flatMap(HttpRouter.params, ({ sourceId }) => withReport(document, manageSource(document, sourceId ?? ''))),
    ),
    HttpRouter.route(
      'GET',
      FEEDBACK_DETAIL_PATH,
      Effect.flatMap(HttpRouter.params, ({ sourceId }) => withReport(document, detail(document, sourceId ?? ''))),
    ),
    HttpRouter.route(
      'POST',
      FEEDBACK_REVIEW_PATH,
      Effect.flatMap(HttpRouter.params, ({ sourceId }) => withReport(document, triage(sourceId ?? '', 'review'))),
    ),
    HttpRouter.route(
      'POST',
      FEEDBACK_BATCH_REVIEW_PATH,
      Effect.flatMap(HttpRouter.params, ({ sourceId }) => withReport(document, reviewSelected(sourceId ?? ''))),
    ),
    HttpRouter.route(
      'POST',
      FEEDBACK_BATCH_CONVERT_PATH,
      Effect.flatMap(HttpRouter.params, ({ sourceId }) => withReport(document, convertSelected(sourceId ?? ''))),
    ),
    HttpRouter.route(
      'POST',
      FEEDBACK_CONVERT_PATH,
      Effect.flatMap(HttpRouter.params, ({ sourceId }) => withReport(document, triage(sourceId ?? '', 'convert'))),
    ),
  ])
}
