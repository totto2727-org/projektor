// @vitest-environment jsdom

import { HttpRouter } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Use the same native document renderer as Vite's virtual module.
import { HtmlServer } from 'effect/ui/html'
import { afterAll, describe, expect, test } from 'vite-plus/test'

import { HTTP_NOT_FOUND, HTTP_OK } from '#contracts/http-status.ts'

import { helpRoutes } from './help-routes.ts'

const ORIGIN = 'https://projektor.example'
const TEMPLATE =
  '<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="app"><!--app-html--></div></body></html>'
describe('public Help in Effect UI', () => {
  const { dispose, handler } = HttpRouter.toWebHandler(
    helpRoutes((page) => HtmlServer.document(TEMPLATE, page)),
    {
      disableLogger: true,
    },
  )

  afterAll(dispose)

  test('serves the existing guide without JavaScript, a Core binding, or a session', async () => {
    const response = await handler(new Request(`${ORIGIN}/help`))
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    expect(response.status).toBe(HTTP_OK)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect({
      language: page.documentElement.lang,
      title: page.title,
      heading: page.querySelector('main h1')?.textContent,
    }).toStrictEqual({ language: 'en', title: 'Help · Projektor', heading: 'Getting started' })
    expect({
      glossary: page.querySelector('dl dd')?.textContent,
      workflow: page.querySelector('ol li:last-child')?.textContent,
    }).toStrictEqual({
      glossary: 'A named body of work (e.g. “Website Redesign”). Every issue lives inside a project.',
      workflow: "Once accepted, it's marked Done.",
    })
  })

  test('keeps login as a native same-origin form with a local return path', async () => {
    const response = await handler(new Request(`${ORIGIN}/help?next=%2Fissues`))
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    const form = page.querySelector('form')
    expect({
      action: form?.getAttribute('action'),
      method: form?.getAttribute('method'),
      submit: form?.querySelector('button[type="submit"]')?.textContent,
    }).toStrictEqual({ action: '/auth/session', method: 'post', submit: 'Log in' })
    expect({
      action: form?.querySelector('input[name="action"]')?.getAttribute('value'),
      returnTo: form?.querySelector('input[name="redirect_url"]')?.getAttribute('value'),
    }).toStrictEqual({ action: 'login', returnTo: '/help?next=%2Fissues' })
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
