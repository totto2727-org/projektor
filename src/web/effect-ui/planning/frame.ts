import { Array, Effect, Schema } from 'effect'
import type { Layer } from 'effect'
import { HttpServerResponse } from 'effect/http'
import type { HttpRouter } from 'effect/http'
import { Head } from 'effect/ui'
import { Html, HtmlHead, HtmlServer } from 'effect/ui/html'
import type { document as viteDocument } from 'virtual:effect/ui/document'

import { HTTP_FORBIDDEN, HTTP_INTERNAL_SERVER_ERROR, HTTP_OK, HTTP_UNAUTHORIZED } from '#contracts/http-status.ts'
import { RequestServices } from '@/request.ts'
import type { PageFailure } from '@/request.ts'

import { EPICS, METRICS, planningHref, SPRINTS } from './contract.ts'
import type { PlanningScope } from './contract.ts'

export type NativeDocument = typeof viteDocument
export type RouteLayer = Layer.Layer<
  never,
  never,
  HttpRouter.HttpRouter | HttpRouter.Request<'Requires', RequestServices>
>
export type PlanningResponse<R = never> = Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>
export type PlanningMarkup = HtmlServer.Rendered<unknown>
export const privateHeaders = { 'cache-control': 'private, no-store', 'referrer-policy': 'same-origin' }
export const staticSsr = { includeProps: false, static: true }
export const routeNames = [
  { path: SPRINTS, title: 'Sprints' },
  { path: EPICS, title: 'Epics' },
  { path: METRICS, title: 'Metrics' },
] as const
export type PlanningPath = (typeof routeNames)[number]['path']
const PageChoices = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    workspace: Schema.String,
    href: Schema.String,
  }),
)

const StatusPage = Html.component({
  name: 'ProjektorPlanningStatus',
  props: Schema.Struct({
    title: Schema.String,
    message: Schema.String,
    projects: PageChoices,
    back: Schema.String,
  }),
  model: Schema.Literal('Static'),
  message: Schema.Never,
}).make({
  init: () => 'Static',
  update: ({ model }) => model,
  head: ({ props }) => [Head.title(`${props.title} · Projektor`), HtmlHead.lang('en')],
  view: (html) => {
    const choices = html.props.projects.map(({ id, href, name, workspace }) => {
      const link = html.a.attr('href', href).children(`${name} · ${workspace}`)
      return html.li.key(id).children(link)
    })
    return html.main
      .class('page-container grid gap-4')
      .children(
        html.h1.class('text-2xl font-bold').children(html.props.title),
        html.p.children(html.props.message),
        html.ul.class('grid gap-2').children(choices),
        html.a.attr('href', html.props.back).children('Back'),
      )
  },
})

export const render = (document: NativeDocument, page: PlanningMarkup, status: number = HTTP_OK): PlanningResponse => {
  if (Array.isReadonlyArrayNonEmpty(page.failures)) {
    return Effect.logError('Projektor planning failed to render.', page.failures).pipe(
      Effect.as(
        HttpServerResponse.text('Unable to render planning.', {
          status: HTTP_INTERNAL_SERVER_ERROR,
          headers: privateHeaders,
        }),
      ),
    )
  }
  return Effect.succeed(
    HttpServerResponse.text(document(page), { status, contentType: 'text/html', headers: privateHeaders }),
  )
}

export const planningPicker = (title: string, projects: typeof PageChoices.Type): Effect.Effect<PlanningMarkup> =>
  HtmlServer.renderToHtml(StatusPage, { title, message: 'Select a project.', projects, back: '/' }, staticSsr)

const publicMessage = ({ status, message }: PageFailure): string => {
  if (status === HTTP_UNAUTHORIZED) {
    return 'Log in to view or change project planning.'
  }
  if (status === HTTP_FORBIDDEN) {
    return 'This planning request is not permitted.'
  }
  return status >= HTTP_INTERNAL_SERVER_ERROR ? 'Planning data is temporarily unavailable.' : message
}

export const reportPlanning =
  (document: NativeDocument, back: PlanningPath): ((failure: PageFailure) => PlanningResponse<RequestServices>) =>
  (failure) =>
    Effect.gen(function* () {
      const { status } = failure
      const { url } = yield* RequestServices
      const search = url.searchParams.toString()
      const page = yield* HtmlServer.renderToHtml(
        StatusPage,
        {
          title: 'Planning request not completed',
          message: publicMessage(failure),
          projects: [],
          back: search ? `${back}?${search}` : back,
        },
        staticSsr,
      )
      return yield* render(document, page, status)
    })

interface NavigationLink {
  path: PlanningPath
  title: string
  href: string
}

export const planningNav = (target: PlanningScope): NavigationLink[] =>
  routeNames.map(({ path, title }) => ({ path, title, href: planningHref(path, target) }))
