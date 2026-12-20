import { Effect, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { HTTP_BAD_GATEWAY, HTTP_BAD_REQUEST, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'
import { CommandOkSchema } from '#core/web/command-contract.ts'
import { coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import type { BrowserCommandClient } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveWorkspaceFunctionContext } from '@/server/function-context.ts'
import type { FunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { wikiAttachmentTarget } from './attachment-target.ts'

const Removal = Schema.Struct({ attachmentId: Schema.NonEmptyString })
const readRemoval = HttpServerRequest.schemaBodyUrlParams(Removal)
const isPageId = Schema.is(Schema.NonEmptyString)
const headers = { 'cache-control': 'private, no-store' }
const invalid = (): ScopeError => new ScopeError(HTTP_BAD_REQUEST, 'A wiki page and attachment are required.')

const deleteAttachment = Effect.fn('Web.wiki.deleteAttachment')(function* (
  client: BrowserCommandClient,
  context: FunctionContext,
  { id, attachmentId }: typeof Removal.Type & { id: string },
) {
  const { core, proof } = client
  const { workspace, page, back } = yield* wikiAttachmentTarget(client, context, id)
  const { url } = yield* RequestServices
  const seed = yield* coreResult(
    WikiSeedDataSchema,
    core.webWikiSeed(proof.request, {
      workspaceId: workspace.id,
      url: new URL(back, url).href,
      slug: page.slug,
      projectId: page.project_id ?? undefined,
    }),
  )
  if (seed.page?.id !== page.id || !seed.attachments.some((item) => item.id === attachmentId)) {
    return yield* new ScopeError(HTTP_NOT_FOUND, 'Attachment not found on this wiki page.')
  }
  const { ok } = yield* coreResult(CommandOkSchema, core.webDeleteStoredAttachment(proof, attachmentId))
  if (!ok) {
    return yield* new ApiError({
      kind: 'schema',
      status: HTTP_BAD_GATEWAY,
      message: 'Removing the attachment was not confirmed.',
    })
  }
  return HttpServerResponse.redirect(back, { status: 303, headers })
})

export const removeWikiAttachment: Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  RequestServices | HttpRouter.RouteContext | HttpServerRequest.HttpServerRequest
> = Effect.gen(function* () {
  const { request, url, invalidate } = yield* RequestServices
  yield* checkSameOriginMutation(request)
  const { id } = yield* HttpRouter.params
  const mediaType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (!isPageId(id) || mediaType !== 'application/x-www-form-urlencoded') {
    return yield* invalid()
  }
  const { attachmentId } = yield* Effect.mapError(readRemoval, invalid)
  const context = yield* resolveWorkspaceFunctionContext({
    workspaceSlug: url.searchParams.get('workspace') ?? undefined,
    projectId: url.searchParams.get('projectId') ?? undefined,
  })
  return yield* runBrowserCommand(context, (client) => deleteAttachment(client, context, { id, attachmentId })).pipe(
    Effect.ensuring(invalidate),
  )
}).pipe(
  Effect.match({
    onFailure: ({ status, message }) => HttpServerResponse.text(message, { status, headers }),
    onSuccess: (value) => value,
  }),
)
