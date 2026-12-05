/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { Array, Effect, Predicate, Schema } from 'effect'
import type { Layer } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official Effect UI server renderer is published at this entry point.
import { HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { HTTP_BAD_REQUEST, HTTP_INTERNAL_SERVER_ERROR, HTTP_NOT_FOUND } from '#contracts/http-status.ts'
import { Created, Published, WikiSeedDataSchema } from '#contracts/web-schemas/wiki.ts'
import { MAX_PAGE_CONTENT_LENGTH, MAX_PAGE_TITLE_LENGTH, MAX_SLUG_LENGTH } from '#contracts/wiki-limits.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { RequestServices } from '@/request.ts'
import { runBrowserCommand } from '@/server/browser-command.ts'
import { ApiError, ScopeError } from '@/server/errors.ts'
import { resolveFunctionContext } from '@/server/function-context.ts'
import { checkSameOriginMutation } from '@/server/mutation.ts'

import { WikiPage, WikiRecovery, wikiHref } from './wiki-page.ts'

const HEADERS = { 'cache-control': 'private, no-store' }
const title = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(MAX_PAGE_TITLE_LENGTH))
const content = Schema.String.check(Schema.isMaxLength(MAX_PAGE_CONTENT_LENGTH))
const slug = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(MAX_SLUG_LENGTH),
  Schema.isPattern(/^[a-z0-9-]+$/u),
)
const Create = Schema.Struct({ title, content, slug })
const Publish = Schema.Struct({ title, content, baseRevisionId: Schema.String, expectedDraftRevision: Schema.String })

const decodeCreate = Schema.decodeEffect(Create)
const decodePublish = Schema.decodeEffect(Publish)
const formText = (form: FormData, name: string): string => {
  const value = form.get(name)
  return Predicate.isString(value) ? value : ''
}

const errorResponse = (status: number, message: string): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(message, { status, headers: HEADERS })

const readPage = (
  document: typeof viteDocument,
  slugValue?: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, RequestServices> =>
  Effect.gen(function* () {
    const services = yield* RequestServices
    const scope = yield* services.scope({ requireWorkspace: true })
    const selected = scope.selection
    if (selected.kind !== 'workspace' && selected.kind !== 'project') {
      return errorResponse(HTTP_BAD_REQUEST, 'Select a workspace.')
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
      return errorResponse(HTTP_NOT_FOUND, 'Wiki page not found.')
    }
    const rendered = yield* HtmlServer.renderToHtml(WikiPage, { seed })
    if (Array.isReadonlyArrayNonEmpty(rendered.failures)) {
      yield* Effect.logError('Wiki page failed to render.', rendered.failures)
      return errorResponse(HTTP_INTERNAL_SERVER_ERROR, 'Unable to render wiki.')
    }
    return HttpServerResponse.text(document(rendered), { contentType: 'text/html', headers: HEADERS })
  }).pipe(
    Effect.match({
      onFailure: (error) => errorResponse(error.status, error.message),
      onSuccess: (response) => response,
    }),
  )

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
      baseRevisionId: formText(form, 'baseRevisionId'),
      expectedDraftRevision: formText(form, 'expectedDraftRevision'),
    }
    return yield* Effect.gen(function* () {
      const input = yield* Predicate.isNotNullish(slugValue) ? decodePublish(values) : decodeCreate(values)
      const workspaceSlug = services.url.searchParams.get('workspace') ?? undefined
      const projectId = services.url.searchParams.get('projectId') ?? undefined
      const context = yield* resolveFunctionContext({ workspaceSlug, projectId }, { requireWorkspace: true })
      const target =
        'slug' in input
          ? (yield* runBrowserCommand(context, ({ core, proof }) =>
              coreResult(
                Created,
                core.webCreateWikiPage(proof, {
                  ...input,
                  ...(Predicate.isNotNullish(context.projectId) ? { projectId: context.projectId } : {}),
                }),
              ),
            )).slug
          : yield* Effect.gen(function* () {
              if (Predicate.isNullish(slugValue)) {
                return yield* Effect.die('Missing wiki slug')
              }
              yield* runBrowserCommand(context, ({ core, proof }) =>
                coreResult(
                  Published,
                  core.webPublishWikiPage(proof, slugValue, {
                    title: input.title,
                    content: input.content,
                    // oxlint-disable-next-line unicorn/no-null -- The publication contract requires explicit null for an absent base revision.
                    baseRevisionId: input.baseRevisionId || null,
                    // oxlint-disable-next-line unicorn/no-null -- The draft precondition contract requires explicit null when no draft exists.
                    expectedDraftRevision: input.expectedDraftRevision || null,
                  }),
                ),
              )
              return slugValue
            })
      return HttpServerResponse.redirect(
        wikiHref(
          { workspaceSlug: context.workspaceSlug ?? '', projectId: context.projectId ?? '' },
          `/wiki/${encodeURIComponent(target)}`,
        ),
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
