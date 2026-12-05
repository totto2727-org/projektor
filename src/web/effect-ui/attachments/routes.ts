import { Array, ByteSize, Effect, Predicate, Schema } from 'effect'
import { HttpIncomingMessage, HttpRouter, HttpServerError, HttpServerResponse } from 'effect/http'
import type { HttpServerRequest } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- HTML upload feedback uses Effect's native server renderer.
import { HtmlServer } from 'effect/ui/html'

import {
  HTTP_BAD_REQUEST,
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_NOT_FOUND,
  HTTP_PAYLOAD_TOO_LARGE,
  HTTP_UNSUPPORTED_MEDIA_TYPE,
} from '#contracts/http-status.ts'
import type { WorkspaceMembership } from '#core/web/scope.ts'
import { uploadToCore } from '@/attachment-upload-transfer.ts'
import {
  MAX_SERVER_FUNCTION_UPLOAD_BYTES,
  UploadAttachmentInputSchema,
  UploadedAttachmentSchema,
} from '@/attachments.ts'
import type { UploadAttachmentInput, UploadedAttachment } from '@/attachments.ts'
import { HTTP_SEE_OTHER, ISSUES_PATH } from '@/effect-ui/issues/contract.ts'
import { issueHref, readIssue } from '@/effect-ui/issues/data.ts'
import { wikiAttachmentTarget } from '@/effect-ui/wiki/attachment-target.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { checkedPageRead, requireDataProject } from '@/server/data-context.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveWorkspaceFunctionContext } from '@/server/function-context.ts'
import type { FunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { ATTACHMENT_UPLOAD_PATH, UploadTargetSchema, wantsHtmlUpload } from './contract.ts'
import type { UploadTarget } from './contract.ts'
import { AttachmentUploadFailure } from './upload-page.ts'

type UploadFailure = ApiError | ScopeError
type UploadOperation<A> = Effect.Effect<A, UploadFailure, RequestServices>
interface UploadWorkspace {
  context: FunctionContext
  workspace: WorkspaceMembership
}
interface Retry {
  back: string
  target: UploadTarget
}

const cap = ByteSize.bytes(MAX_SERVER_FUNCTION_UPLOAD_BYTES)
const headers = { 'cache-control': 'private, no-store', vary: 'Accept', 'referrer-policy': 'same-origin' }
const encodeSuccess = HttpServerResponse.schemaJson(
  Schema.Struct({ ok: Schema.Literal(true), value: UploadedAttachmentSchema }),
)
const encodeFailure = HttpServerResponse.schemaJson(
  Schema.Struct({ ok: Schema.Literal(false), status: Schema.Number, message: Schema.String }),
)
const decodeForm = Schema.decodeEffect(Schema.fromFormData(UploadAttachmentInputSchema))
const decodeTarget = Schema.decodeEffect(Schema.fromFormData(UploadTargetSchema))

const invalidForm = (): ScopeError => new ScopeError(HTTP_BAD_REQUEST, 'Select a file and a valid attachment target.')
const oversized = (): ApiError =>
  new ApiError({
    kind: 'request',
    status: HTTP_PAYLOAD_TOO_LARGE,
    message: 'Upload exceeds the 10 MiB limit including form data.',
  })

const readMultipart = (request: HttpServerRequest.HttpServerRequest): Effect.Effect<FormData, UploadFailure> =>
  Effect.gen(function* () {
    const contentType = request.headers['content-type'] ?? ''
    const mediaType = contentType.split(';')[0]?.trim().toLowerCase()
    if (mediaType !== 'multipart/form-data') {
      return yield* new ApiError({
        kind: 'request',
        status: HTTP_UNSUPPORTED_MEDIA_TYPE,
        message: 'Send attachment uploads as multipart form data.',
      })
    }
    const body = yield* request.arrayBuffer.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, cap),
      Effect.mapError(({ reason }) =>
        reason instanceof HttpServerError.RequestParseError && reason.reason === 'BodyTooLarge'
          ? oversized()
          : invalidForm(),
      ),
    )
    // Effect's persisted multipart parser needs a filesystem. On Workers use native FormData only after bounded reading.
    return yield* Effect.tryPromise({
      try: async () => new Response(body, { headers: { 'content-type': contentType } }).formData(),
      catch: invalidForm,
    })
  })

const validateUpload = (form: FormData): Effect.Effect<UploadAttachmentInput, UploadFailure> =>
  Effect.gen(function* () {
    const input = yield* decodeForm(form).pipe(Effect.mapError(invalidForm))
    if (input.file.size > MAX_SERVER_FUNCTION_UPLOAD_BYTES) {
      return yield* oversized()
    }
    return input
  })

const uploadWorkspace = (target: UploadTarget): UploadOperation<UploadWorkspace> =>
  Effect.gen(function* () {
    const context = yield* resolveWorkspaceFunctionContext({ workspaceSlug: target.workspaceSlug })
    const { selection } = context.scope
    if (selection.kind !== 'workspace' && selection.kind !== 'project') {
      return yield* new ScopeError(HTTP_FORBIDDEN, 'Selected workspace is not accessible.')
    }
    return { context, workspace: selection.workspace }
  })

const uploadJson = (form: FormData): UploadOperation<UploadedAttachment> =>
  Effect.gen(function* () {
    const input = yield* validateUpload(form)
    const { context, workspace } = yield* uploadWorkspace(input)
    return yield* runBrowserCommand(context, () => uploadToCore(input, workspace.id))
  })

const failureTemplate =
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><!--app-html--></body></html>'
const genericMessage = 'The upload could not be completed.'
const htmlFailure = (
  { status, message }: UploadFailure,
  retry?: Retry,
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  const mayRetry = status !== HTTP_FORBIDDEN && status !== HTTP_NOT_FOUND
  const page = HtmlServer.renderToHtml(
    AttachmentUploadFailure,
    {
      message: status >= HTTP_INTERNAL_SERVER_ERROR ? genericMessage : message,
      back: retry?.back ?? ISSUES_PATH,
      target: mayRetry ? retry?.target : undefined,
    },
    { includeProps: false },
  )
  return Effect.map(page, (rendered) =>
    Array.isReadonlyArrayNonEmpty(rendered.failures)
      ? HttpServerResponse.text(genericMessage, { status: HTTP_INTERNAL_SERVER_ERROR, headers })
      : HttpServerResponse.text(HtmlServer.document(failureTemplate, rendered), {
          status,
          contentType: 'text/html',
          headers,
        }),
  )
}

const uploadAndRedirect = (
  form: FormData,
  workspaceId: string,
  retry: Retry,
): UploadOperation<HttpServerResponse.HttpServerResponse> => {
  const write = validateUpload(form).pipe(
    Effect.flatMap(({ file }) => uploadToCore({ ...retry.target, file }, workspaceId)),
  )
  return Effect.matchEffect(write, {
    onSuccess: () => Effect.succeed(HttpServerResponse.redirect(retry.back, { status: HTTP_SEE_OTHER, headers })),
    onFailure: (error) => htmlFailure(error, retry),
  })
}

const uploadHtml = (form: FormData): UploadOperation<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* () {
    const submitted = yield* decodeTarget(form).pipe(Effect.mapError(invalidForm))
    const { context, workspace } = yield* uploadWorkspace(submitted)
    if (submitted.entityType === 'wiki_page') {
      return yield* runBrowserCommand(context, (client) =>
        Effect.gen(function* () {
          const { page, back } = yield* wikiAttachmentTarget(client, context, submitted.entityId)
          const target: UploadTarget = { workspaceSlug: workspace.slug, entityType: 'wiki_page', entityId: page.id }
          return yield* uploadAndRedirect(form, workspace.id, { back, target })
        }),
      )
    }
    return yield* runBrowserCommand(context, ({ core, proof }) =>
      Effect.gen(function* () {
        const issue = yield* readIssue({ core, request: proof.request }, { workspace, identifier: submitted.entityId })
        const project = yield* checkedPageRead(() =>
          requireDataProject(context.scope, issue.project_id ?? '', workspace.id),
        )
        const back = issueHref({ ...issue, workspaceSlug: workspace.slug })
        const target = { workspaceSlug: workspace.slug, entityType: 'issue', entityId: issue.id } as const
        if (Predicate.isNotNullish(project.archived_at)) {
          return yield* htmlFailure(new ScopeError(HTTP_FORBIDDEN, 'Archived projects cannot be changed.'), {
            back,
            target,
          })
        }
        return yield* uploadAndRedirect(form, workspace.id, { back, target })
      }),
    )
  })

const internalFailure = HttpServerResponse.jsonUnsafe(
  { ok: false, status: HTTP_INTERNAL_SERVER_ERROR, message: genericMessage },
  { status: HTTP_INTERNAL_SERVER_ERROR, headers },
)

const respond = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const form = Effect.andThen(checkSameOriginMutation(services.request), readMultipart(request))
    const response = wantsHtmlUpload(services.request.headers.get('accept') ?? '')
      ? Effect.flatMap(form, uploadHtml).pipe(
          Effect.matchEffect({
            onSuccess: (value): Effect.Effect<HttpServerResponse.HttpServerResponse> => Effect.succeed(value),
            onFailure: (failure) => htmlFailure(failure),
          }),
        )
      : Effect.flatMap(form, uploadJson).pipe(
          Effect.matchEffect({
            onSuccess: (value) => encodeSuccess({ ok: true, value }, { status: HTTP_CREATED, headers }),
            onFailure: ({ status, message }) => encodeFailure({ ok: false, status, message }, { status, headers }),
          }),
          Effect.orElseSucceed(() => internalFailure),
        )
    return yield* response.pipe(Effect.ensuring(services.invalidate))
  })

/**
 * Register the same-origin browser multipart upload endpoint.
 *
 * @returns {ReturnType<typeof HttpRouter.add>} The route layer with per-request Web services.
 */
export const attachmentRoutes = (): ReturnType<typeof HttpRouter.add<never, RequestServices>> =>
  HttpRouter.add('POST', ATTACHMENT_UPLOAD_PATH, respond)
