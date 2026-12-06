import { assert, onTestFinished } from '@effect/vitest'
import { Context, Layer } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'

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

export const postFields = (fields: Record<string, string>, requestOrigin?: string): RequestInit =>
  submit(new URLSearchParams(fields), requestOrigin)
