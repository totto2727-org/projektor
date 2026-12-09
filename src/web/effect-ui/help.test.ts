import { afterAll, describe, expect, test } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlHydrate, HtmlServer } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'

import { defaultBrand } from '#contracts/deployment-brand.ts'
import { HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { HelpPage } from './help-page.ts'
import { helpRoutes } from './help-routes.ts'

const ORIGIN = 'https://projektor.example'
const TEMPLATE =
  '<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="app"><!--app-html--></div></body></html>'
const decodeState = Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

describe('public Help in Effect UI', () => {
  const { dispose, handler } = HttpRouter.toWebHandler(
    helpRoutes((page) => HtmlServer.document(TEMPLATE, page)),
    {
      disableLogger: true,
    },
  )

  afterAll(dispose)

  test('serves the guide as private HTML without a Core binding or a session', async () => {
    const response = await handler(new Request(`${ORIGIN}/help`))

    expect({
      status: response.status,
      htmlContentType: response.headers.get('content-type')?.includes('text/html'),
      cacheControl: response.headers.get('cache-control'),
    }).toStrictEqual({ status: HTTP_OK, htmlContentType: true, cacheControl: 'private, no-store' })

    const html = await response.text()

    expect(html).toMatch(/<html\b[^>]*\blang="en"/u)
    expect(html).toMatch(/<title\b[^>]*>Help · Projektor<\/title>/u)
    expect(html).toMatch(/<body\b[^>]*\bdata-projektor-page="help"/u)
    expect(html).toContain('Getting started')
  })

  test('ships one named static model and decodes the SSR props for hydration', async () => {
    const props = { brand: defaultBrand, returnTo: '/help?next=%2Fissues' }
    const result = await runTestEffect(
      Effect.gen(function* () {
        const rendered = yield* HtmlServer.renderToHtml(HelpPage, props, { includeProps: true })
        const state = yield* decodeState(HtmlServer.serializeState(rendered.state))
        return {
          failures: rendered.failures,
          models: Object.entries(state).filter(([key]) => key.startsWith('/')),
          props: yield* HtmlHydrate.decodeProps(HelpPage, state),
        }
      }),
    )

    expect(result).toStrictEqual({ failures: [], models: [['/ProjektorHelp', 'Static']], props })
  })

  test('presents the glossary, workflow and native login within the guide', async () => {
    expect.hasAssertions()

    const host = TestHost.layer()
    await runTestEffect(
      Effect.gen(function* () {
        const returnTo = '/help?next=%2Fissues'
        const play = yield* HtmlPlay.make(HelpPage, { brand: defaultBrand, returnTo })
        const main = HtmlLocator.role('main')
        const heading = HtmlLocator.role('heading', { level: 1, name: 'Getting started' })
        yield* play.expect(Locator.inside(main, heading)).toHaveText('Getting started')
        const glossary = play.root.all(Locator.inside(Locator.tag('dl'), Locator.tag('dd')))
        const workflow = play.root.all(Locator.inside(Locator.tag('ol'), Locator.tag('li')))

        expect(glossary.map((node) => Locator.textOf(node)).at(0)).toBe(
          'A named body of work (e.g. “Website Redesign”). Every issue lives inside a project.',
        )
        expect(workflow.map((node) => Locator.textOf(node)).at(-1)).toBe("Once accepted, it's marked Done.")

        const form = Locator.and(
          Locator.tag('form'),
          Locator.attr('action', '/auth/session'),
          Locator.attr('method', 'post'),
        )
        const submit = Locator.and(HtmlLocator.role('button', { name: 'Log in' }), Locator.attr('type', 'submit'))
        yield* play.expect(Locator.inside(form, submit)).toHaveText('Log in')
        const field = (name: string): Locator.Locator =>
          Locator.inside(form, Locator.and(Locator.tag('input'), Locator.attr('name', name)))
        const action = play.root.get(field('action'))
        const destination = play.root.get(field('redirect_url'))

        expect(HtmlLocator.value(action)).toBe('login')
        expect(HtmlLocator.value(destination)).toBe(returnTo)
        // oxlint-disable-next-line rules/no-effect-provide -- Mount the help form in the Effect UI test host for route and field assertions.
      }).pipe(Effect.scoped, Effect.provide(host)),
    )
  })

  test('answers native HEAD but leaves other paths and mutation methods unhandled', async () => {
    const [head, unrelated, post] = await Promise.all([
      handler(new Request(`${ORIGIN}/help`, { method: 'HEAD' })),
      handler(new Request(`${ORIGIN}/issues`)),
      handler(new Request(`${ORIGIN}/help`, { method: 'POST' })),
    ])

    expect(head.status).toBe(HTTP_OK)
    await expect(head.text()).resolves.toBe('')
    expect(unrelated.status).toBe(HTTP_NOT_FOUND)
    expect(post.status).toBe(HTTP_NOT_FOUND)
  })
})
