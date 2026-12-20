import { Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import type { HttpRouter, HttpServerRequest } from 'effect/http'
import { HttpApiBuilder } from 'effect/http-api'

import { HTTP_BAD_GATEWAY, HTTP_BAD_REQUEST, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { LinksSchema } from '#contracts/web-schemas/issues.ts'
import { CommandIdSchema, CommandOkSchema } from '#core/web/command-contract.ts'
import { coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'

import { authorizedIssue, decodeIssueForm, issueHeaders } from './commands.ts'
import { HTTP_SEE_OTHER } from './contract.ts'
import { issueHref, readIssue } from './data.ts'
import {
  issueRelationsAnchor,
  RelationDraft,
  RelationType,
  relationWrites,
  RelationValues,
  RemoveRelationForm,
} from './relations-contract.ts'

export type ReportRelationFailure = (
  failure: PageFailure,
  recovery?: { back: string; draft?: typeof RelationDraft.Type },
) => Effect.Effect<HttpServerResponse.HttpServerResponse>
type RelationWrite = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  PageFailure,
  RequestServices | HttpServerRequest.HttpServerRequest
>

const createForm = decodeIssueForm(RelationDraft)
const removeForm = decodeIssueForm(RemoveRelationForm)
const isRelationType = Schema.is(RelationType)
const decodeRelation = Schema.decodeEffect(RelationValues)
const invalidRelation = (): ScopeError =>
  new ScopeError(HTTP_BAD_REQUEST, 'Choose a relation type and enter an issue reference such as PROJ-123.')
const redirect = (location: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.redirect(location, { status: HTTP_SEE_OTHER, headers: issueHeaders })

const create = (report: ReportRelationFailure): RelationWrite =>
  Effect.gen(function* () {
    const form = yield* createForm
    const { context, issue, workspace, project } = yield* authorizedIssue(form)
    const back = `${issueHref({ ...issue, workspaceSlug: workspace.slug })}#${issueRelationsAnchor}`
    const draft = {
      workspaceSlug: workspace.slug,
      projectId: project.id,
      issueId: issue.id,
      target: form.target,
      type: form.type,
    }
    const written = runBrowserCommand(context, ({ core, proof }) =>
      Effect.gen(function* () {
        if (!isRelationType(form.type)) {
          return yield* invalidRelation()
        }
        const { target, type } = yield* decodeRelation({ type: form.type, target: form.target.toUpperCase() }).pipe(
          Effect.mapError(invalidRelation),
        )
        const related = yield* readIssue({ core, request: proof.request }, { workspace, identifier: target })
        return yield* coreResult(
          CommandIdSchema,
          core.webCreateIssueLink(proof, { sourceIssueId: issue.id, targetIssueId: related.id, type }),
        )
      }),
    )
    return yield* Effect.matchEffect(written, {
      onSuccess: () => Effect.succeed(redirect(back)),
      onFailure: (failure) => report(failure, { back, draft }),
    })
  })

const remove = (report: ReportRelationFailure): RelationWrite =>
  Effect.gen(function* () {
    const form = yield* removeForm
    const { context, issue, workspace, project } = yield* authorizedIssue(form)
    const back = `${issueHref({ ...issue, workspaceSlug: workspace.slug })}#${issueRelationsAnchor}`
    const removed = runBrowserCommand(context, ({ core, proof }) =>
      Effect.gen(function* () {
        const links = yield* coreResult(
          LinksSchema,
          core.webIssueLinks(proof.request, { workspaceId: workspace.id, identifier: issue.id, projectId: project.id }),
        )
        if (!links.some(({ id }) => id === form.linkId)) {
          yield* new ScopeError(HTTP_NOT_FOUND, 'Relation not found on this issue.')
        }
        const result = yield* coreResult(CommandOkSchema, core.webDeleteIssueLink(proof, { id: form.linkId }))
        if (!result.ok) {
          yield* new ApiError({
            kind: 'schema',
            status: HTTP_BAD_GATEWAY,
            message: 'Removing the issue relation was not confirmed.',
          })
        }
      }),
    )
    return yield* Effect.matchEffect(removed, {
      onSuccess: () => Effect.succeed(redirect(back)),
      onFailure: (failure) => report(failure, { back }),
    })
  })

const respond = (
  operation: RelationWrite,
  report: ReportRelationFailure,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices | HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const { invalidate } = yield* RequestServices
    return yield* operation.pipe(
      Effect.matchEffect({ onFailure: (error) => report(error), onSuccess: Effect.succeed }),
      Effect.ensuring(invalidate),
    )
  })

export const relationCommandRoutes = (
  report: ReportRelationFailure,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>> => {
  const handlers = HttpApiBuilder.group(relationWrites, 'relations', (group) =>
    group
      .handleRaw('create', () => respond(create(report), report))
      .handleRaw('remove', () => respond(remove(report), report)),
  )
  return HttpApiBuilder.layer(relationWrites).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- Register relation forms with their add and remove handlers and feature error renderer.
    Layer.provide([handlers, HttpServer.layerServices]),
  )
}
