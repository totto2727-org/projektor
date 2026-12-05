import { Context, Iterable, Layer, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { assert, expect, onTestFinished } from 'vite-plus/test'

import { runTestEffect } from '#tests/run-effect.ts'
import { attachmentRoutes } from '@/effect-ui/attachments/routes.ts'
import { issueDataFixture } from '@/features/issues/test/data-fixture.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'

import { issueRoutes } from './routes.ts'

const origin = 'https://projektor.example'
export const detailPath = '/projects/A/issues/1/original-issue?workspace=workspace'
const template = '<!doctype html><html><head><meta charset="utf-8"></head><body><!--app-html--></body></html>'
export type Fixture = ReturnType<typeof issueDataFixture> & {
  request: (path: string, options?: RequestInit) => Promise<Response>
}
export const fixture = (): Fixture => {
  const database = issueDataFixture()
  onTestFinished(database.close)
  const { dispose, handler } = HttpRouter.toWebHandler(
    Layer.merge(
      issueRoutes((page) => HtmlServer.document(template, page)),
      attachmentRoutes(),
    ),
    {
      disableLogger: true,
    },
  )
  onTestFinished(dispose)
  const request = async (path: string, options?: RequestInit): Promise<Response> => {
    const nativeRequest = new Request(new URL(path, origin), options)
    const services = await runTestEffect(makeRequestServices(nativeRequest, database.env))
    const context = Context.make(RequestServices, services)
    return handler(nativeRequest, context)
  }
  return { ...database, request }
}
export const submit = (body: URLSearchParams, requestOrigin = origin): RequestInit => ({
  method: 'POST',
  body,
  headers: { origin: requestOrigin },
})
export const readPage = async (pending: Promise<Response>): Promise<string> => {
  const response = await pending
  const html = await response.text()
  assert(response.ok, html)
  return html
}

export const issueIdentity = { workspaceSlug: 'workspace', projectId: 'project-a', issueId: 'issue-a' }

export const sectionMarkup = (html: string, marker: string): string => {
  const section = RegExp.escape(marker)
  const markup = new RegExp(`<section\\b[^>]* ${section}[^>]*>.*?</section>`, 'su').exec(html)?.[0]
  assert(Predicate.isString(markup))
  return markup
}

export const formMarkup = (html: string, action: string, match?: string): string => {
  const endpoint = RegExp.escape(action)
  const forms = html.matchAll(new RegExp(`<form\\b[^>]* action="${endpoint}"[^>]*>.*?</form>`, 'gsu'))
  const markup = forms.find(([form]) => Predicate.isNullish(match) || form.includes(match))?.[0]
  assert(Predicate.isString(markup))
  expect(markup).toMatch(/^<form\b[^>]* method="post"/u)
  expect(markup).toMatch(/<button\b[^>]* type="submit"/u)
  return markup
}

export const hiddenField = (name: string, value: string): string =>
  `<input type="hidden" name="${name}" value="${value}">`

interface FormPostOptions {
  identity: Readonly<Record<string, string>>
  fields?: Readonly<Record<string, string>>
}

export const formPost = (html: string, action: string, { identity, fields }: FormPostOptions): RequestInit => {
  const form = formMarkup(html, action)
  Iterable.forEach(Object.entries(identity), ([name, value]) => {
    expect(form).toContain(hiddenField(name, value))
  })
  return submit(new URLSearchParams({ ...identity, ...fields }))
}
