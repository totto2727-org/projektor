import { Array, ByteSize, Effect, Schema } from 'effect'
import { HttpIncomingMessage, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'

import { HTTP_BAD_REQUEST, HTTP_CREATED } from '#contracts/http-status.ts'
import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import { CreatedSource, Ok, SourceFields } from '#contracts/web-schemas/feedback.ts'
import { coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ScopeError } from '@/server/errors.ts'

import { HTTP_SEE_OTHER, feedbackHref, sourcePath } from './contract.ts'
import { requireManager } from './data.ts'
import { requireFormMutation } from './form.ts'
import { HEADERS, render, renderOptions } from './response.ts'
import type { Document, FeedbackHandler } from './response.ts'
import { SourceToken } from './source-page.ts'

const MAX_SOURCE_FORM_KIB = 300
const MAX_MANAGE_FORM_KIB = 1
const SourceOperation = Schema.Literals(['pause', 'resume', 'rotate', 'revoke'])
const ManageForm = Schema.Struct({ operation: SourceOperation, confirmed: Schema.optionalKey(Schema.Literal('yes')) })
const Rotated = Schema.Struct({ token: Schema.NonEmptyString })

const createForm = HttpServerRequest.schemaBodyUrlParams(SourceFields).pipe(
  Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(MAX_SOURCE_FORM_KIB)),
  Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Enter a source name and valid source configuration.')),
)

const manageForm = HttpServerRequest.schemaBodyUrlParams(ManageForm).pipe(
  Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(MAX_MANAGE_FORM_KIB)),
  Effect.mapError(() => new ScopeError(HTTP_BAD_REQUEST, 'Select a valid operation from the source settings.')),
)

const selectedProject = Effect.gen(function* () {
  const services = yield* RequestServices
  const scope = yield* services.scope({ requireProject: true })
  if (scope.selection.kind !== 'project') {
    return yield* new ScopeError(HTTP_BAD_REQUEST, 'Select a project before modifying feedback sources.')
  }
  yield* requireManager(scope.selection.workspace)
  const project = { workspaceSlug: scope.selection.workspace.slug, projectId: scope.selection.project.id }
  return { scope, project }
})

export const createSource = (document: Document): FeedbackHandler =>
  Effect.gen(function* () {
    yield* requireFormMutation
    const form = yield* createForm
    const name = form.name.trim()
    if (!isNonEmptyText(name)) {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'Enter a source name.')
    }
    const { project, scope } = yield* selectedProject
    const description = form.description.trim()
    const allowedOrigins = form.origins
      .split(/[\n,]/u)
      .map((origin) => origin.trim())
      .filter((origin) => isNonEmptyText(origin))
    const { id, token } = yield* runBrowserCommand({ scope, ...project }, ({ core, proof }) =>
      coreResult(
        CreatedSource,
        core.webCreateFeedbackSource(proof, {
          projectId: project.projectId,
          name,
          ...(isNonEmptyText(description) ? { description } : undefined),
          ...(Array.isArrayNonEmpty(allowedOrigins) ? { allowedOrigins } : undefined),
        }),
      ),
    )
    const page = yield* HtmlServer.renderToHtml(
      SourceToken,
      {
        token,
        sourceHref: feedbackHref(project, sourcePath(id)),
        title: 'Feedback source created',
      },
      renderOptions,
    )
    return yield* render(document, page, { status: HTTP_CREATED })
  })

export const manageSource = (document: Document, sourceId: string): FeedbackHandler =>
  Effect.gen(function* () {
    yield* requireFormMutation
    const { operation, confirmed } = yield* manageForm
    const changingToken = operation === 'rotate' || operation === 'revoke'
    if (changingToken && confirmed !== 'yes') {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'Confirm before disabling the existing feedback token.')
    }
    const { project, scope } = yield* selectedProject
    const input = { sourceId, projectId: project.projectId }
    const context = { scope, ...project }
    const sourceHref = feedbackHref(project, sourcePath(sourceId))
    if (operation === 'rotate') {
      const { token } = yield* runBrowserCommand(context, ({ core, proof }) =>
        coreResult(Rotated, core.webRotateFeedbackSourceToken(proof, input)),
      )
      const page = yield* HtmlServer.renderToHtml(
        SourceToken,
        { token, sourceHref, title: 'Feedback token rotated' },
        renderOptions,
      )
      return yield* render(document, page)
    }
    yield* runBrowserCommand(context, ({ core, proof }) => {
      const invoked =
        operation === 'revoke'
          ? core.webRevokeFeedbackSource(proof, input)
          : core.webUpdateFeedbackSource(proof, { ...input, isActive: operation === 'resume' })
      return coreResult(Ok, invoked)
    })
    return HttpServerResponse.redirect(sourceHref, { status: HTTP_SEE_OTHER, headers: HEADERS })
  })
