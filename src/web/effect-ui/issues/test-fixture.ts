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
export const parse = async (response: Response): Promise<Document> =>
  new DOMParser().parseFromString(await response.text(), 'text/html')
export const submit = (body: URLSearchParams, requestOrigin = origin): RequestInit => ({
  method: 'POST',
  body,
  headers: { origin: requestOrigin },
})
export const formSubmission = (
  page: Document | HTMLElement,
  action: string,
  fields: Readonly<Record<string, string>>,
): RequestInit => {
  const form = page.querySelector(`form[action="${action}"]`)
  assert(form instanceof HTMLFormElement)
  expect(form.method).toBe('post')
  expect(form.querySelector('button[type="submit"]')).not.toBeNull()
  const body = new URLSearchParams()
  Iterable.forEach(new FormData(form), ([name, value]) => {
    if (Predicate.isString(value)) {
      body.append(name, value)
    }
  })
  Iterable.forEach(Object.entries(fields), ([name, value]) => {
    body.set(name, value)
  })
  return submit(body)
}
