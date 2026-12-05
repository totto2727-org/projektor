/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Array, Effect, Predicate, Schema } from 'effect'
import type { Layer } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official Effect UI server renderer is published at this entry point.
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { HTTP_BAD_REQUEST, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import {
  Created,
  DraftRevision,
  DraftState,
  Published,
  SavedDraft,
  WikiSeedDataSchema,
} from '#contracts/web-schemas/wiki.ts'
import { MAX_PAGE_CONTENT_LENGTH, MAX_PAGE_TITLE_LENGTH, MAX_SLUG_LENGTH } from '#contracts/wiki-limits.ts'
import { renderMarkdownEffect } from '@/components/markdown/effect.ts'
import type { MarkdownRenderError } from '@/components/markdown/effect.ts'
import type { RenderedMarkdown } from '@/components/markdown/render.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { WIKI_MARKDOWN_ID, WikiDraftPreview, WikiRevision } from './wiki-history.ts'
import { WikiPage, WikiRecovery } from './wiki-page.ts'
import { wikiHref } from './wiki-paths.ts'

const HEADERS = { 'cache-control': 'private, no-store' }
const STATIC_SSR = { includeProps: false }
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/u
const MARKDOWN_SLOT = `<div id="${WIKI_MARKDOWN_ID}"></div>`
type Seed = typeof WikiSeedDataSchema.Type
const title = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_PAGE_TITLE_LENGTH))
const content = Schema.String.check(Schema.isMaxLength(MAX_PAGE_CONTENT_LENGTH))
const slug = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(MAX_SLUG_LENGTH),
  Schema.isPattern(/^[a-z0-9-]+$/u),
)
const Create = Schema.Struct({ title, content, slug })
const EditorFields = Schema.Struct({ title, content })
const FormRevision = Schema.Struct({
  baseRevisionId: Schema.String,
  expectedDraftRevision: Schema.String,
  intent: Schema.Literals(['publish', 'save-draft', 'discard-draft']),
})

const decodeCreate = Schema.decodeEffect(Create)
const decodeEditor = Schema.decodeEffect(EditorFields)
const isFormRevision = Schema.is(FormRevision)
const formText = (form: FormData, name: string): string => {
  const value = form.get(name)
  return Predicate.isString(value) ? value : ''
}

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
  markdown?: RenderedMarkdown,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* () {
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
    return HttpServerResponse.text(document({ ...rendered, html }), { contentType: 'text/html', headers: HEADERS })
  })

const loadSeed = (
  slugValue?: string,
): Effect.Effect<typeof WikiSeedDataSchema.Type, ApiError | ScopeError, RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope({ requireWorkspace: true })
    const selected = scope.selection
    if (selected.kind !== 'workspace' && selected.kind !== 'project') {
      return yield* new ScopeError(HTTP_BAD_REQUEST, 'Select a workspace.')
    }
    const seed = yield* coreResult(
      WikiSeedDataSchema,
      services.core.webWikiSeed(
        browserRequest(services.request),
        selected.workspace.id,
        services.url.toString(),
        slugValue,
        selected.kind === 'project' ? selected.project.id : undefined,
      ),
    )
    if (Predicate.isNotNullish(slugValue) && !seed.page) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'Wiki page not found.')
    }
    return seed
  })

const readPage = (
  document: typeof viteDocument,
  slugValue?: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> =>
  Effect.gen(function* () {
    const seed = yield* loadSeed(slugValue)
    const markdown = seed.mode === 'read' && seed.page ? yield* renderWikiMarkdown(seed, seed.page.content) : undefined
    const rendered = yield* HtmlServer.renderToHtml(WikiPage, { seed, toc: markdown?.toc ?? [] }, STATIC_SSR)
    return yield* wikiResponse(document, rendered, markdown)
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
    const seed = yield* loadSeed(slugValue)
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
        { seed, diff, revisionId: view.revisionId },
        STATIC_SSR,
      )
      return yield* wikiResponse(document, rendered)
    }
    const { draft } = yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(DraftState, core.webWikiDraft(proof, slugValue)),
    )
    if (Predicate.isNullish(draft)) {
      return yield* new ScopeError(HTTP_NOT_FOUND, 'No saved draft found.')
    }
    const markdown = yield* renderWikiMarkdown(seed, draft.content)
    const rendered = yield* HtmlServer.renderToHtml(
      WikiDraftPreview,
      { seed, title: draft.title, toc: markdown.toc },
      STATIC_SSR,
    )
    return yield* wikiResponse(document, rendered, markdown)
  }).pipe(
    Effect.match({
      onFailure: (error) => errorResponse(error.status, error.message),
      onSuccess: (response) => response,
    }),
  )

const updatePage = Effect.fn('Web.wiki.updatePage')(function* (
  context: Effect.Success<ReturnType<typeof resolveFunctionContext>>,
  values: typeof EditorFields.Encoded & { slug: string },
  form: FormData,
) {
  const revision: unknown = {
    baseRevisionId: form.get('baseRevisionId'),
    expectedDraftRevision: form.get('expectedDraftRevision'),
    intent: form.get('intent'),
  }
  if (!isFormRevision(revision)) {
    return yield* new ScopeError(HTTP_BAD_REQUEST, 'The wiki edit action and revision fields are required.')
  }
  const slugValue = values.slug
  const path = `/wiki/${encodeURIComponent(slugValue)}`
  const precondition = {
    // oxlint-disable-next-line unicorn/no-null -- The Core draft precondition requires null when no draft head exists.
    expectedDraftRevision: revision.expectedDraftRevision || null,
  }
  if (revision.intent === 'discard-draft') {
    yield* runBrowserCommand(context, ({ core, proof }) =>
      coreResult(DraftRevision, core.webDiscardWikiDraft(proof, slugValue, precondition)),
    )
    return `${path}/edit`
  }

  const edit = yield* decodeEditor(values)
  const payload = {
    title: edit.title,
    content: edit.content,
    // oxlint-disable-next-line unicorn/no-null -- The Core editor contract requires null when no base revision exists.
    baseRevisionId: revision.baseRevisionId || null,
    ...precondition,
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
        ...(Predicate.isNotNullish(context.projectId) ? { projectId: context.projectId } : {}),
      }),
    ),
  )
  return `/wiki/${encodeURIComponent(created.slug)}`
})

const submit = (
  document: typeof viteDocument,
  slugValue?: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    yield* checkSameOriginMutation(services.request)
    const form = yield* Effect.tryPromise({
      try: async () => services.request.formData(),
      catch: () => new ScopeError(HTTP_BAD_REQUEST, 'Invalid form.'),
    })
    const values = {
      title: formText(form, 'title'),
      content: formText(form, 'content'),
      slug: formText(form, 'slug'),
    }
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

/**
 * Register wiki pages and native form submissions using request-local services.
 * @param {typeof viteDocument} document The native document renderer.
 * @returns {Layer.Layer} The request-scoped wiki router layer.
 */
export const wikiRoutes = (
  document: typeof viteDocument,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request.From<'Requires', RequestServices>> =>
  HttpRouter.addAll([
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
  ])
