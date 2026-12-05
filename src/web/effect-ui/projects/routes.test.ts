// @vitest-environment jsdom

import { Context, Effect, Layer, Predicate, Schema } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlHydrate, HtmlServer } from 'effect/ui/html'
import { afterAll, assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_FORBIDDEN, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { featureDatabase } from '@/features/planning/action-test-fixture.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'

import { ProjectCatalog } from './catalog.ts'
import { projectCatalogRoutes, projectOverviewRoutes } from './routes.ts'

const ORIGIN = 'https://front.example'
const REDIRECT_STATUS = 303
const TEMPLATE = '<!doctype html><html><head></head><body><div id="app"><!--app-html--></div></body></html>'
const decodeState = Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

const renderDocument = (page: Parameters<typeof HtmlServer.document>[1]): string => HtmlServer.document(TEMPLATE, page)
const projectRoutes = Layer.merge(projectCatalogRoutes(renderDocument), projectOverviewRoutes(renderDocument))
type ProjectRouter = ReturnType<
  typeof HttpRouter.toWebHandler<never, never, Layer.Services<typeof projectRoutes>, never>
>
const openProjectRoutes = (): ProjectRouter => HttpRouter.toWebHandler(projectRoutes)

type Fixture = (path: string, init?: RequestInit) => Promise<Response>
const makeRequestFixture =
  (handler: ProjectRouter['handler']): ((role?: 'owner' | 'viewer') => Fixture) =>
  (role = 'owner') => {
    const database = featureDatabase()
    database.sqlite.prepare('UPDATE workspace_members SET role = ? WHERE user_id = ?').run(role, 'u1')
    const environment = testEnvironment(database.db, 'owner@example.test', {
      DEFAULT_WORKSPACE_SLUG: 'alpha',
      AUTO_JOIN_ROLE: 'none',
    })
    return async (path: string, init?: RequestInit): Promise<Response> => {
      const request = new Request(`${ORIGIN}${path}`, init)
      const services = await runTestEffect(makeRequestServices(request, environment))
      return handler(request, Context.make(RequestServices, services))
    }
  }

const createForm = (origin: string, workspaceSlug = 'alpha'): RequestInit => ({
  method: 'POST',
  headers: { Origin: origin },
  body: new URLSearchParams({ workspaceSlug, name: 'Project fresh', key: 'FRESH', description: 'From native form' }),
})

const overviewPath = '/projects/view/project?workspace=alpha'
const projectForm = (fields: Record<string, string>, origin = ORIGIN): RequestInit => ({
  method: 'POST',
  headers: { Origin: origin },
  body: new URLSearchParams({ workspaceSlug: 'alpha', projectId: 'p1', ...fields }),
})

describe('project catalog routes', () => {
  const { handler, dispose } = openProjectRoutes()
  const requestFixture = makeRequestFixture(handler)

  afterAll(dispose)

  test('server-renders allowed projects, correct project links, and an accessible create form', async () => {
    const request = requestFixture()
    const response = await request('/')
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    expect({ status: response.status, cache: response.headers.get('cache-control'), title: page.title }).toStrictEqual({
      status: HTTP_OK,
      cache: 'private, no-store',
      title: 'Projects · Projektor',
    })
    expect(page.querySelector('main li a')?.getAttribute('href')).toBe(
      '/projects/view/other?projectId=other&workspace=alpha',
    )
    expect(page.querySelector('form')?.getAttribute('action')).toBe('/projects/new')
    expect(page.querySelector('main')?.textContent).not.toContain('Foreign')
  })

  test('adopts the SSR input and filters the project list in place', async () => {
    expect.hasAssertions()
    const request = requestFixture()
    const response = await request('/')
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    const markup = page.querySelector('#app')
    const stateJson = page.querySelector('#state')?.textContent
    assert(Predicate.isNotNullish(markup))
    assert(Predicate.isString(stateJson))
    const app = document.importNode(markup, true)
    document.body.replaceChildren(app)
    const search = app.querySelector('input[type="search"]')
    assert(search instanceof HTMLInputElement)
    const hydrate = Effect.gen(function* () {
      const state = yield* decodeState(stateJson)
      const props = HtmlHydrate.decodeProps(ProjectCatalog, state)
      const root = yield* HtmlHydrate.hydrateEffect(ProjectCatalog, props, app, state)
      yield* root.adopted
      expect(app.querySelector('input[type="search"]')).toBe(search)
      search.value = 'other'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      yield* Effect.promise(async () => {
        await expect
          .poll(() => Array.from(app.querySelectorAll('li a'), (item) => item.textContent))
          .toStrictEqual(['Other'])
      })
    })
    await runTestEffect(Effect.scoped(hydrate))
  })

  test('creates the project via the same-origin form without JavaScript, then lists it', async () => {
    const request = requestFixture()
    const result = await request('/projects/new', createForm(ORIGIN))
    expect(result.status).toBe(REDIRECT_STATUS)
    expect(result.headers.get('location')).toMatch(/^\/projects\/view\/project-fresh\?projectId=.+&workspace=alpha$/u)
    const listing = await request('/')
    await expect(listing.text()).resolves.toContain('Project fresh')
  })

  test('denies a cross-origin request before a project is stored', async () => {
    const request = requestFixture()
    const result = await request('/projects/new', createForm('https://other.example'))
    expect(result.status).toBe(HTTP_FORBIDDEN)
    const listing = await request('/')
    await expect(listing.text()).resolves.not.toContain('Project fresh')
  })

  test('denies an otherwise valid create command for a different workspace', async () => {
    const request = requestFixture()
    const result = await request('/projects/new', createForm(ORIGIN, 'beta'))
    expect(result.status).toBe(HTTP_FORBIDDEN)
  })

  test('hides the form and rejects forged writes for a viewer', async () => {
    const request = requestFixture('viewer')
    const listing = await request('/')
    await expect(listing.text()).resolves.not.toContain('/projects/new')
    const result = await request('/projects/new', createForm(ORIGIN))
    expect(result.status).toBe(HTTP_FORBIDDEN)
  })
})

describe('project overview routes', () => {
  const { handler, dispose } = openProjectRoutes()
  const requestFixture = makeRequestFixture(handler)

  afterAll(dispose)

  test('renders the selected project and its flow tables without JavaScript', async () => {
    const response = await requestFixture()(overviewPath)
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    expect({ status: response.status, cache: response.headers.get('cache-control'), title: page.title }).toStrictEqual({
      status: HTTP_OK,
      cache: 'private, no-store',
      title: 'Project · Projektor',
    })
    expect(Array.from(page.querySelectorAll('table caption'), ({ textContent }) => textContent)).toStrictEqual([
      'Throughput',
      'Cumulative flow by status',
    ])
  })

  test('saves a project description and renders the submitted text as text', async () => {
    const request = requestFixture()
    const result = await request('/projects/description', projectForm({ description: ' A <b>plain</b> description. ' }))
    expect(result.status).toBe(REDIRECT_STATUS)
    const response = await request(overviewPath)
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    expect(page.querySelector('textarea')?.value).toBe('A <b>plain</b> description.')
    expect(Predicate.isNotNullish(page.querySelector('main b'))).toBe(false)
  })

  test('archives and restores a project from a same-origin form', async () => {
    const request = requestFixture()
    const archive = await request('/projects/archive', projectForm({ operation: 'archive' }))
    expect(archive.status).toBe(REDIRECT_STATUS)
    const archived = await request(overviewPath)
    await expect(archived.text()).resolves.toContain('Unarchive project')
    const restore = await request('/projects/archive', projectForm({ operation: 'restore' }))
    expect(restore.status).toBe(REDIRECT_STATUS)
    const restored = await request(overviewPath)
    await expect(restored.text()).resolves.toContain('Archive project')
  })

  test('rejects a cross-origin change and hides details of a foreign project', async () => {
    const request = requestFixture()
    const mutation = await request('/projects/archive', projectForm({ operation: 'archive' }, 'https://other.example'))
    expect(mutation.status).toBe(HTTP_FORBIDDEN)
    const response = await request('/projects/view/foreign?workspace=beta')
    expect(response.status).toBe(HTTP_FORBIDDEN)
    await expect(response.text()).resolves.not.toContain('Foreign')
  })
})
