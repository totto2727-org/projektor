/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Array, Effect, Predicate, Schema, String } from 'effect'
import type { Layer } from 'effect'
import { HttpIncomingMessage, HttpRouter, HttpServerError, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { isInteractiveBrowserSession } from '#contracts/api-auth.ts'
import { WikiContentText, WikiTitleText } from '#contracts/free-text.ts'
import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_NOT_FOUND,
  HTTP_PAYLOAD_TOO_LARGE,
} from '#contracts/http-status.ts'
import { wikiRevisionAt } from '#contracts/inputs/wiki.ts'
import {
  Created,
  Deleted,
  DraftRevision,
  DraftState,
  Ok,
  Page,
  Published,
  Restored,
  SavedDraft,
  Verified,
  WikiSeedDataSchema,
} from '#contracts/web-schemas/wiki.ts'
import { MAX_SLUG_LENGTH } from '#contracts/wiki-limits.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { renderMarkdownEffect } from '@/components/markdown/effect.ts'
import type { MarkdownRenderError } from '@/components/markdown/effect.ts'
import type { RenderedMarkdown } from '@/components/markdown/render.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import type { BrowserCommandClient } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext, resolveWorkspaceFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { removeWikiAttachment } from './attachment-actions.ts'
import { WIKI_MARKDOWN_ID, WikiDraftPreview, WikiRevision } from './wiki-history.ts'
import { WikiPage, WikiRecovery, WikiTrashReceipt } from './wiki-page.ts'
import type { WikiTrashResult } from './wiki-page.ts'
import { wikiHref, wikiManagementPath, wikiPagePath } from './wiki-paths.ts'
import type { WikiManagementAction } from './wiki-paths.ts'

const HEADERS = { 'cache-control': 'private, no-store' }
const STATIC_SSR = { includeProps: false }
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/u
const MARKDOWN_SLOT = `<div id="${WIKI_MARKDOWN_ID}"></div>`
type Seed = typeof WikiSeedDataSchema.Type
const slug = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(MAX_SLUG_LENGTH),
  Schema.isPattern(/^[a-z0-9-]+$/u),
)
const Create = Schema.Struct({ title: WikiTitleText, content: WikiContentText, slug })
const EditorFields = Schema.Struct({ title: WikiTitleText, content: WikiContentText })
const FormRevision = Schema.Struct({
  baseRevisionId: Schema.String,
  expectedDraftRevision: Schema.String,
  intent: Schema.Literals(['publish', 'save-draft', 'discard-draft']),
})
const RestoreRevision = Schema.Struct({ revisionId: Schema.NonEmptyString, baseRevisionId: Schema.NonEmptyString })

const decodeCreate = Schema.decodeEffect(Create)
const decodeEditor = Schema.decodeEffect(EditorFields)
const isFormRevision = Schema.is(FormRevision)
const isRestoreRevision = Schema.is(RestoreRevision)
const isPageId = Schema.is(Schema.NonEmptyString)
// Decode submitted text first so revision conflicts and invalid edits can return the author's draft.
const submittedField = Schema.optionalKey(Schema.String)
const SubmittedEditor = Schema.Struct({
  title: submittedField,
  content: submittedField,
  slug: submittedField,
  intent: submittedField,
  baseRevisionId: submittedField,
  expectedDraftRevision: submittedField,
})
const decodeSubmittedEditor = HttpIncomingMessage.schemaBodyUrlParams(SubmittedEditor)
const decodeMove = HttpIncomingMessage.schemaBodyUrlParams(Schema.Struct({ parentId: Schema.String }))
const decodeRestore = HttpIncomingMessage.schemaBodyUrlParams(Schema.Struct({ baseRevisionId: Schema.NonEmptyString }))

const formReadFailure = (failure: Schema.SchemaError | HttpServerError.HttpServerError): ApiError | ScopeError =>
  HttpServerError.isHttpServerError(failure) &&
  failure.reason instanceof HttpServerError.RequestParseError &&
  failure.reason.reason === 'BodyTooLarge'
    ? new ApiError({ kind: 'request', status: HTTP_PAYLOAD_TOO_LARGE, message: 'Wiki form is too large.' })
    : new ScopeError(HTTP_BAD_REQUEST, 'Invalid Wiki form.')

const readMutationForm = <A>(
  decode: (
    incoming: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<A, Schema.SchemaError | HttpServerError.HttpServerError>,
): Effect.Effect<A, ApiError | ScopeError, HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const incoming = yield* HttpServerRequest.HttpServerRequest
    if (incoming.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'Submit the Wiki form from its page.')
    }
    return yield* Effect.mapError(decode(incoming), formReadFailure)
  })

const errorResponse = (status: number, message: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(message, { status, headers: HEADERS })

const wikiPages = (nodes: Seed['tree']): { title: string; slug: string }[] =>
  nodes.flatMap((node) => [{ title: node.title, slug: node.slug }, ...wikiPages(node.children)])

const markdownFailure = (error: MarkdownRenderError): Effect.Effect<never, ApiError> =>
  Effect.andThen(
    Effect.logError('Wiki Markdown failed to render.', error),
    new ApiError({ kind: 'request', status: HTTP_INTERNAL_SERVER_ERROR, message: 'Unable to render wiki.' }),
  )

const renderWikiMarkdown = (seed: Seed, source: string): Effect.Effect<RenderedMarkdown, ApiError> =>
  renderMarkdownEffect(source.replace(FRONTMATTER, ''), {
    pages: wikiPages(seed.tree),
    workspaceSlug: seed.workspaceSlug,
    projectId: seed.projectId,
  }).pipe(Effect.catchTag('MarkdownRenderError', markdownFailure))

const wikiResponse = (
  document: typeof viteDocument,
  rendered: HtmlServer.Rendered<unknown>,
  options?: { markdown?: RenderedMarkdown; status?: number },
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* () {
    const markdown = options?.markdown
    if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
      yield* Effect.logError('Wiki page failed to render.', rendered.failures)
      return errorResponse(HTTP_INTERNAL_SERVER_ERROR, 'Unable to render wiki.')
    }
    if (markdown && !rendered.html.includes(MARKDOWN_SLOT)) {
      yield* Effect.logError('Wiki page is missing its Markdown slot.')
      return errorResponse(HTTP_INTERNAL_SERVER_ERROR, 'Unable to render wiki.')
    }
    const html = markdown
      ? rendered.html.replace(
          MARKDOWN_SLOT,
          () =>
            `<div id="${WIKI_MARKDOWN_ID}" class="markdown-content prose prose-sm max-w-none">${markdown.html}</div>`,
        )
      : rendered.html
    return HttpServerResponse.text(document({ ...rendered, html }), {
      status: options?.status,
      contentType: 'text/html',
      headers: HEADERS,
    })
  })

const loadSeed = (
  slugValue?: string,
): Effect.Effect<{ seed: Seed; scope: RequestScope }, ApiError | ScopeError, RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope({ requireWorkspace: true })
    const selected = scope.selection
    if (selected.kind !== 'workspace' && selected.kind !== 'project') {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'Select a workspace.')
    }
    const seed = yield* coreResult(
      WikiSeedDataSchema,
      services.core.webWikiSeed(browserRequest(services.request), {
        workspaceId: selected.workspace.id,
        url: services.url.toString(),
        slug: slugValue,
        projectId: selected.kind === 'project' ? selected.project.id : undefined,
      }),
    )
    if (Predicate.isNotNullish(slugValue) && !seed.page) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Wiki page not found.')
    }
    return { seed, scope }
  })

const managementControls = (seed: Seed, scope: RequestScope): { canWrite: boolean; canTrash: boolean } => {
  const { selection } = scope
  if (!isInteractiveBrowserSession(scope.auth) || (selection.kind !== 'workspace' && selection.kind !== 'project')) {
    return { canWrite: false, canTrash: false }
  }
  // The visible project catalog does not disclose grant roles. Core authorizes each project write.
  const projectPage = Predicate.isNotNullish(seed.page?.project_id)
  const { role } = selection.workspace
  return { canWrite: projectPage || role !== 'viewer', canTrash: projectPage || role === 'owner' || role === 'admin' }
}

const readPage = (
  document: typeof viteDocument,
  slugValue?: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> =>
  Effect.gen(function* () {
    const { seed, scope } = yield* loadSeed(slugValue)
    const markdown = seed.mode === 'read' && seed.page ? yield* renderWikiMarkdown(seed, seed.page.content) : undefined
    const controls = managementControls(seed, scope)
    const projectId = seed.page?.project_id
    const active =
      Predicate.isNullish(projectId) ||
      scope.projects.some((project) => project.id === projectId && Predicate.isNullish(project.archived_at))
    const rendered = yield* HtmlServer.renderToHtml(
      WikiPage,
      { seed, toc: markdown?.toc ?? [], ...controls, canAttach: controls.canWrite && active && !seed.publicViewer },
      STATIC_SSR,
    )
    return yield* wikiResponse(document, rendered, { markdown })
  }).pipe(
    Effect.match({
      onFailure: (error) => errorResponse(error.status, error.message),
      onSuccess: (response) => response,
    }),
  )

const supplementalPage = (
  document: typeof viteDocument,
  slugValue: string,
  view: { kind: 'revision'; revisionId: string } | { kind: 'draft' },
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> =>
  Effect.gen(function* () {
    const { seed, scope } = yield* loadSeed(slugValue)
    const context = yield* resolveFunctionContext(
      {
        workspaceSlug: seed.workspaceSlug,
        projectId: seed.projectId || undefined,
      },
      { requireWorkspace: true },
    )
    if (view.kind === 'revision') {
      const { diff } = yield* runBrowserCommand(context, ({ core, proof }) =>
        coreResult(Schema.Struct({ diff: Schema.String }), core.webWikiDiff(proof, slugValue, view.revisionId)),
      )
      const rendered = yield* HtmlServer.renderToHtml(
        WikiRevision,
        { seed, diff, revisionId: view.revisionId, canWrite: managementControls(seed, scope).canWrite },
        STATIC_SSR,
      )
      return yield* wikiResponse(document, rendered)
    }
    const draftState = yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(DraftState, core.webWikiDraft(proof, slugValue)),
    )
    if (draftState.kind === 'missing') {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'No saved draft found.')
    }
    const { draft } = draftState
    const markdown = yield* renderWikiMarkdown(seed, draft.content)
    const rendered = yield* HtmlServer.renderToHtml(
      WikiDraftPreview,
      { seed, title: draft.title, toc: markdown.toc },
      STATIC_SSR,
    )
    return yield* wikiResponse(document, rendered, { markdown })
  }).pipe(
    Effect.match({
      onFailure: (error) => errorResponse(error.status, error.message),
      onSuccess: (response) => response,
    }),
  )

const updatePage = Effect.fn('Web.wiki.updatePage')(function* (
  context: Effect.Success<ReturnType<typeof resolveFunctionContext>>,
  values: typeof EditorFields.Encoded & { slug: string },
  revision: typeof SubmittedEditor.Type,
) {
  if (!isFormRevision(revision)) {
    return yield* new ScopeError(HTTP_BAD_REQUEST, 'The wiki edit action and revision fields are required.')
  }
  const slugValue = values.slug
  const path = `/wiki/${encodeURIComponent(slugValue)}`
  const draftPrecondition = wikiRevisionAt(revision.expectedDraftRevision || undefined)
  if (revision.intent === 'discard-draft') {
    yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(DraftRevision, core.webDiscardWikiDraft(proof, slugValue, { draftPrecondition })),
    )
    return `${path}/edit`
  }

  const edit = yield* decodeEditor(values)
  const payload = {
    title: edit.title,
    content: edit.content,
    baseRevisionId: revision.baseRevisionId || undefined,
    draftPrecondition,
  }
  if (revision.intent === 'save-draft') {
    yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(SavedDraft, core.webSaveWikiDraft(proof, slugValue, payload)),
    )
    return `${path}/edit`
  }

  yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(Published, core.webPublishWikiPage(proof, slugValue, payload)),
  )
  return path
})

const createPage = Effect.fn('Web.wiki.createPage')(function* (
  context: Effect.Success<ReturnType<typeof resolveFunctionContext>>,
  values: typeof Create.Encoded,
) {
  const input = yield* decodeCreate(values)
  const created = yield* runBrowserCommand(context, ({ core, proof }) =>
    coreResult(
      Created,
      core.webCreateWikiPage(proof, {
        ...input,
        ...(Predicate.isNotNullish(context.projectId) ? { projectId: context.projectId } : undefined),
      }),
    ),
  )
  return `/wiki/${encodeURIComponent(created.slug)}`
})

const submit = (
  document: typeof viteDocument,
  slugValue?: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices | HttpServerRequest.HttpServerRequest> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    yield* checkSameOriginMutation(services.request)
    const form = yield* readMutationForm(decodeSubmittedEditor)
    const values = { title: form.title ?? '', content: form.content ?? '', slug: form.slug ?? '' }
    return yield* Effect.gen(function* () {
      const workspaceSlug = services.url.searchParams.get('workspace') ?? undefined
      const projectId = services.url.searchParams.get('projectId') ?? undefined
      const context = yield* resolveFunctionContext({ workspaceSlug, projectId }, { requireWorkspace: true })
      const target = yield* Predicate.isNullish(slugValue)
        ? createPage(context, values)
        : updatePage(context, { ...values, slug: slugValue }, form)
      return HttpServerResponse.redirect(
        wikiHref({ workspaceSlug: context.workspaceSlug ?? '', projectId: context.projectId ?? '' }, target),
        { status: 303, headers: HEADERS },
      )
    }).pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          Effect.gen(function* () {
            const known = error instanceof ApiError || error instanceof ScopeError
            const status = known ? error.status : HTTP_BAD_REQUEST
            const message = known ? error.message : 'Invalid wiki form.'
            const rendered = yield* HtmlServer.renderToHtml(WikiRecovery, {
              message,
              title: values.title,
              content: values.content,
              returnTo: '/wiki',
            })
            if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
              yield* Effect.logError('Wiki recovery page failed to render.', rendered.failures)
              return errorResponse(HTTP_INTERNAL_SERVER_ERROR, 'Unable to render wiki recovery.')
            }
            return HttpServerResponse.text(document(rendered), { status, contentType: 'text/html', headers: HEADERS })
          }),
        onSuccess: Effect.succeed,
      }),
    )
  }).pipe(
    Effect.match({
      onFailure: (error) =>
        error instanceof ApiError || error instanceof ScopeError
          ? errorResponse(error.status, error.message)
          : errorResponse(HTTP_BAD_REQUEST, 'Invalid wiki form.'),
      onSuccess: (response) => response,
    }),
  )

const readManagementPage = Effect.fn('Web.wiki.readManagementPage')(function* (
  { core, proof }: BrowserCommandClient,
  id: string,
) {
  const current = yield* coreResult(Page, core.webWikiPage(proof, id))
  // The read also accepts slugs, but an ID from a stale form must not match a replacement page's slug.
  if (current.id !== id) {
    return yield* new ScopeError(HTTP_NOT_FOUND, 'Wiki page not found.')
  }
  return current
})

const movePage = Effect.fn('Web.wiki.movePage')(function* (client: BrowserCommandClient, id: string, parentId: string) {
  if (String.isNonEmpty(parentId)) {
    yield* readManagementPage(client, parentId)
  }
  const { core, proof } = client
  return yield* coreResult(
    Ok,
    core.webUpdateWikiPage(proof, id, { parent: parentId ? { kind: 'page', parentId } : { kind: 'root' } }),
  )
})

const restoreRevision = Effect.fn('Web.wiki.restoreRevision')(function* (
  { core, proof }: BrowserCommandClient,
  id: string,
  input: unknown,
) {
  if (!isRestoreRevision(input)) {
    return yield* new ScopeError(HTTP_BAD_REQUEST, 'A revision and the current page’s base revision are required.')
  }
  return yield* coreResult(
    Ok,
    core.webRestoreWikiRevision(proof, {
      slug: id,
      revisionId: input.revisionId,
      baseRevisionId: input.baseRevisionId,
    }),
  )
})

const submitManagement = (
  document: typeof viteDocument,
  action: WikiManagementAction | 'restore-revision',
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  RequestServices | HttpRouter.RouteContext | HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const { request, url } = yield* RequestServices
    yield* checkSameOriginMutation(request)
    const { id, revisionId } = yield* HttpRouter.params
    if (!isPageId(id)) {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'A wiki page ID is required.')
    }
    const context = yield* resolveWorkspaceFunctionContext({
      workspaceSlug: url.searchParams.get('workspace') ?? undefined,
      projectId: url.searchParams.get('projectId') ?? undefined,
    })
    const selected = { workspaceSlug: context.workspaceSlug, projectId: context.projectId ?? '' }
    const redirect = (slugValue: string): HttpServerResponse.HttpServerResponse =>
      HttpServerResponse.redirect(wikiHref(selected, wikiPagePath(slugValue)), { status: 303, headers: HEADERS })
    const showTrash = (result: WikiTrashResult): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
      HtmlServer.renderToHtml(
        WikiTrashReceipt,
        {
          result,
          undo: wikiHref(selected, wikiManagementPath(id, 'undo')),
          back: wikiHref(selected, '/wiki'),
        },
        STATIC_SSR,
      ).pipe(
        Effect.flatMap((rendered) =>
          wikiResponse(document, rendered, {
            status: result.kind === 'conflict' ? HTTP_CONFLICT : undefined,
          }),
        ),
      )
    return yield* runBrowserCommand(context, (client) =>
      Effect.gen(function* () {
        const { core, proof } = client
        if (action === 'undo') {
          return yield* coreResult(Restored, core.webUndeleteWikiPage(proof, id)).pipe(
            Effect.map((restored) => redirect(restored.slug)),
            Effect.catch((error) =>
              error.status === HTTP_CONFLICT
                ? showTrash({ kind: 'conflict', message: error.message })
                : Effect.fail(error),
            ),
          )
        }
        const current = yield* readManagementPage(client, id)
        if (action === 'verify') {
          yield* coreResult(Verified, core.webVerifyWikiPage(proof, current.id))
          return redirect(current.slug)
        }
        if (action === 'move') {
          const { parentId } = yield* readMutationForm(decodeMove)
          yield* movePage(client, current.id, parentId)
          return redirect(current.slug)
        }
        if (action === 'restore-revision') {
          const { baseRevisionId } = yield* readMutationForm(decodeRestore)
          yield* restoreRevision(client, current.id, { revisionId, baseRevisionId })
          return redirect(current.slug)
        }
        yield* coreResult(Deleted, core.webDeleteWikiPage(proof, current.id, { cascade: true }))
        return yield* showTrash({ kind: 'trashed', title: current.title })
      }),
    )
  }).pipe(
    Effect.match({
      onFailure: (error) => errorResponse(error.status, error.message),
      onSuccess: (response) => response,
    }),
  )

/**
 * Register wiki pages and native form submissions using request-local services.
 * @param {typeof viteDocument} document The native document renderer.
 * @returns {Layer.Layer} The request-scoped wiki router layer.
 */
export const wikiRoutes = (
  document: typeof viteDocument,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request.From<'Requires', RequestServices>> =>
  HttpRouter.addAll([
    HttpRouter.route('POST', '/wiki/:id/attachments/remove', removeWikiAttachment),
    HttpRouter.route('GET', '/wiki', readPage(document)),
    HttpRouter.route('GET', '/wiki/new', readPage(document)),
    HttpRouter.route(
      'GET',
      '/wiki/:slug/preview',
      Effect.flatMap(HttpRouter.params, ({ slug: value }) =>
        supplementalPage(document, value ?? '', { kind: 'draft' }),
      ),
    ),
    HttpRouter.route(
      'GET',
      '/wiki/:slug/revisions/:revisionId',
      Effect.flatMap(HttpRouter.params, ({ slug: value, revisionId }) =>
        supplementalPage(document, value ?? '', { kind: 'revision', revisionId: revisionId ?? '' }),
      ),
    ),
    HttpRouter.route(
      'GET',
      '/wiki/:slug',
      Effect.flatMap(HttpRouter.params, ({ slug: value }) => readPage(document, value)),
    ),
    HttpRouter.route(
      'GET',
      '/wiki/:slug/edit',
      Effect.flatMap(HttpRouter.params, ({ slug: value }) => readPage(document, value)),
    ),
    HttpRouter.route('POST', '/wiki/new', submit(document)),
    HttpRouter.route(
      'POST',
      '/wiki/:slug/edit',
      Effect.flatMap(HttpRouter.params, ({ slug: value }) => submit(document, value)),
    ),
    HttpRouter.route('POST', '/wiki/:id/verify', submitManagement(document, 'verify')),
    HttpRouter.route('POST', '/wiki/:id/trash', submitManagement(document, 'trash')),
    HttpRouter.route('POST', '/wiki/:id/undo', submitManagement(document, 'undo')),
    HttpRouter.route('POST', '/wiki/:id/move', submitManagement(document, 'move')),
    HttpRouter.route('POST', '/wiki/:id/revisions/:revisionId/restore', submitManagement(document, 'restore-revision')),
  ])
