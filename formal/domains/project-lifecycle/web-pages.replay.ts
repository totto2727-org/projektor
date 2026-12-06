import { Context, Layer } from 'effect'
import { HttpRouter } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- HtmlServer is only exported from effect/ui/html.
import { HtmlServer } from 'effect/ui/html'
import { afterAll, describe, expect, test, vi } from 'vite-plus/test'

import { HTTP_OK } from '#contracts/http-status.ts'
import { runInOrder, runTestEffect } from '#tests/run-effect.ts'
import { issueRoutes } from '@/effect-ui/issues/routes.ts'
import { projectCatalogRoutes, projectOverviewRoutes } from '@/effect-ui/projects/routes.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { featureDatabase } from '@/test/feature-fixture.ts'

vi.doMock(import('cloudflare:workers'), async () => {
  const stub = await import('#tests/node-worker-entrypoint.ts')
  return Object.fromEntries(Object.entries(stub))
})

const { settingsRoutes } = await import('@/effect-ui/settings/routes.ts')

const origin = 'https://front.example'
const template = '<!doctype html><html><head></head><body><div id="app"><!--app-html--></div></body></html>'

const routes = Layer.mergeAll(
  projectCatalogRoutes((page) => HtmlServer.document(template, page)),
  projectOverviewRoutes((page) => HtmlServer.document(template, page)),
  issueRoutes((page) => HtmlServer.document(template, page)),
  settingsRoutes((page) => HtmlServer.document(template, page)),
)

describe('project-lifecycle web GET routes (/projects/view, /my-issues, /settings/*)', () => {
  const { dispose, handler } = HttpRouter.toWebHandler(routes, { disableLogger: true })

  afterAll(dispose)

  test('renders /projects/view, /my-issues, /settings/groups, and /settings/tokens against SQLite', async () => {
    const database = featureDatabase()
    const environment = testEnvironment(database.db, 'owner@example.test', {
      AUTO_JOIN_ROLE: 'none',
      DEFAULT_WORKSPACE_SLUG: 'alpha',
    })
    const getPage = async (path: string): Promise<Response> => {
      const request = new Request(`${origin}${path}`)
      const services = await runTestEffect(makeRequestServices(request, environment))
      return handler(request, Context.make(RequestServices, services))
    }

    const paths = [
      '/projects/view?projectId=p1&workspace=alpha',
      '/my-issues?workspace=alpha',
      '/settings/groups?workspace=alpha',
      '/settings/tokens?workspace=alpha',
    ]
    const results: { html: boolean; status: number }[] = []
    await runInOrder(paths, async (path) => {
      const res = await getPage(path)
      results.push({ html: Boolean(res.headers.get('content-type')?.includes('text/html')), status: res.status })
    })
    expect(results).toStrictEqual(paths.map(() => ({ html: true, status: HTTP_OK })))
  })
})
