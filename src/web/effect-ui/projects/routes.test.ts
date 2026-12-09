import { afterAll, describe, expect, test } from '@effect/vitest'
import { Context, Effect, Layer, Schema } from 'effect'
import { HttpRouter } from 'effect/http'
import { HtmlServer } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'

import { defaultBrand } from '#contracts/deployment-brand.ts'
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_OK } from '#contracts/http-status.ts'
import { ProjectOverviewSchema, ProjectSummariesSchema } from '#contracts/web-schemas/projects.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { browserRequest, coreResult } from '@/core.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { featureDatabase } from '@/test/feature-fixture.ts'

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
  (handler: ProjectRouter['handler']): ((role?: 'owner' | 'admin' | 'member' | 'viewer') => Fixture) =>
  (role = 'owner') => {
    const database = featureDatabase()
    database.sqlite.prepare('UPDATE workspace_members SET role = ? WHERE user_id = ?').run(role, 'u1')
    if (role === 'member') {
      database.sqlite.exec(`
        INSERT INTO user_groups (id,workspace_id,name,created_at) VALUES ('g1','w1','Members',1);
        INSERT INTO user_group_members (group_id,user_id,added_by,added_at) VALUES ('g1','u1','u1',1);
        INSERT INTO group_project_grants (group_id,project_id,role) VALUES ('g1','p1','member');
      `)
    }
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

describe('project Core replies', () => {
  test('omits absent catalog metadata but preserves archived entries and tenant visibility', async () => {
    const { db, sqlite } = featureDatabase()
    sqlite.exec(`
      UPDATE projects SET slug = NULL WHERE id = 'p1';
      UPDATE projects SET archived_at = 42, description = 'Stored description' WHERE id = 'other';
    `)
    const { CORE } = testEnvironment(db, 'owner@example.test')
    const request = browserRequest(new Request(`${ORIGIN}/`))
    const catalog = await runTestEffect(
      coreResult(
        ProjectSummariesSchema,
        Effect.promise(async () => CORE.webProjectCatalog(request, true)),
      ),
    )
    const base = {
      workspace_id: 'w1',
      workspace_name: 'Alpha',
      workspace_slug: 'alpha',
      open_issue_count: 0,
      backlog_issue_count: 0,
      created_at: 1,
      updated_at: 1,
    }

    expect(catalog).toStrictEqual([
      {
        ...base,
        id: 'other',
        name: 'Other',
        key: 'OTHER',
        slug: 'other',
        description: 'Stored description',
        archived_at: 42,
      },
      { ...base, id: 'p1', name: 'Project', key: 'PROJ' },
    ])
  })

  test('omits missing project and recent issue fields while retaining joined status data', async () => {
    const { db, sqlite } = featureDatabase()
    sqlite.exec(`
      UPDATE projects SET slug = NULL WHERE id = 'p1';
      INSERT INTO task_statuses (id,workspace_id,key,name,category,position,is_default)
        VALUES ('review','w1','review','Review','in_progress',1,0);
      INSERT INTO issues (id,workspace_id,project_id,number,title,created_by_id,created_at,updated_at,status_id)
        VALUES ('old','w1','p1',1,'Without status','u1',1,1,NULL),
          ('new','w1','p1',2,'In review','u1',1,2,'review');
    `)
    const { CORE } = testEnvironment(db, 'owner@example.test')
    const request = browserRequest(new Request(`${ORIGIN}/projects/view?projectId=p1&workspace=alpha`))
    const overview = await runTestEffect(
      coreResult(
        ProjectOverviewSchema,
        Effect.promise(async () => CORE.webProjectOverview(request, 'w1', 'p1')),
      ),
    )

    expect(overview.project).toStrictEqual({
      id: 'p1',
      name: 'Project',
      key: 'PROJ',
      workspaceId: 'w1',
      createdAt: 1,
      updatedAt: 1,
    })
    expect(overview.issues).toStrictEqual([
      {
        id: 'new',
        number: 2,
        title: 'In review',
        project_key: 'PROJ',
        status_name: 'Review',
        status_key: 'review',
        status_category: 'in_progress',
        updated_at: 2,
      },
      { id: 'old', number: 1, title: 'Without status', project_key: 'PROJ', updated_at: 1 },
    ])
  })
})

describe('project catalog search', () => {
  test('serializes the searchable catalog and its stateless children for hydration', async () => {
    const state = await runTestEffect(
      Effect.gen(function* () {
        const rendered = yield* HtmlServer.renderToHtml(ProjectCatalog, {
          brand: defaultBrand,
          projects: [
            {
              id: 'p1',
              name: 'Project',
              key: 'PROJ',
              href: '/projects/view/project',
              workspaceName: 'Alpha',
              archived: false,
              openIssues: 0,
            },
          ],
          writable: [{ id: 'alpha', slug: 'alpha', name: 'Alpha', role: 'owner' }],
          archivedHref: '/?archived=true',
          includeArchived: false,
        })
        return yield* decodeState(HtmlServer.serializeState(rendered.state))
      }),
    )

    expect(state).toMatchObject({
      '/ProjektorCatalog': { query: '' },
      '/ProjektorCatalog/ProjektorCreateProject[]': 'Static',
      '/ProjektorCatalog/ProjektorCatalogCard[p1]': 'Static',
    })
  })

  test('filters existing project links in place when the user edits the search', async () => {
    expect.hasAssertions()

    const common = { workspaceName: 'Alpha', archived: false, openIssues: 0 }
    const interaction = Effect.gen(function* () {
      const catalog = yield* HtmlPlay.make(ProjectCatalog, {
        brand: defaultBrand,
        projects: [
          { ...common, id: 'other', name: 'Other', key: 'OTHER', href: '/projects/view/other' },
          { ...common, id: 'p1', name: 'Project', key: 'PROJ', href: '/projects/view/project' },
        ],
        writable: [],
        archivedHref: '/?archived=true',
        includeArchived: false,
      })
      const filter = HtmlLocator.role('searchbox', { name: 'Filter projects' })
      const results = Locator.inside(Locator.tag('ul'), HtmlLocator.role('link'))
      const original = catalog.root.get(filter)
      yield* catalog.expect(results).toHaveCount(2)
      yield* catalog.type(filter, 'other')
      yield* catalog.expect(results).toHaveText('Other')

      expect(catalog.root.get(filter)).toBe(original)
    })
    const host = TestHost.layer()
    // oxlint-disable-next-line rules/no-effect-provide -- Run the project catalog interaction in an isolated Effect UI test host.
    await runTestEffect(interaction.pipe(Effect.scoped, Effect.provide(host)))
  })
})

describe('project catalog routes', () => {
  const { handler, dispose } = openProjectRoutes()
  const requestFixture = makeRequestFixture(handler)

  afterAll(dispose)

  test('server-renders allowed projects, correct project links, and an accessible create form', async () => {
    const request = requestFixture()
    const response = await request('/')

    expect({ status: response.status, cache: response.headers.get('cache-control') }).toStrictEqual({
      status: HTTP_OK,
      cache: 'private, no-store',
    })

    const html = await response.text()

    expect(html).toMatch(/<title\b[^>]*>Projects · Projektor<\/title>/u)
    expect(html).toMatch(
      /<a\b[^>]* href="\/projects\/view\/other\?projectId=other&amp;workspace=alpha"[^>]*>Other<\/a>/u,
    )
    expect(html).toMatch(/<form\b[^>]* action="\/projects\/new"/u)
    expect(html).not.toContain('Foreign')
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

  test('omits archived projects from the default catalog even when selected, unless includeArchived=true', async () => {
    const request = requestFixture()
    const archive = await request('/projects/archive', projectForm({ operation: 'archive', projectId: 'other' }))

    expect(archive.status).toBe(REDIRECT_STATUS)

    const defaultResponse = await request('/')
    const defaultHtml = await defaultResponse.text()
    const selectedResponse = await request('/?projectId=other&workspace=alpha')
    const selectedHtml = await selectedResponse.text()
    const archivedResponse = await request('/?includeArchived=true')
    const archivedHtml = await archivedResponse.text()

    expect({
      defaultHasProject: defaultHtml.includes('Project'),
      defaultHasOther: defaultHtml.includes('Other'),
      selectedHasProject: selectedHtml.includes('Project'),
      selectedHasOther: selectedHtml.includes('Other'),
      archivedHasProject: archivedHtml.includes('Project'),
      archivedHasOther: archivedHtml.includes('Other'),
    }).toStrictEqual({
      defaultHasProject: true,
      defaultHasOther: false,
      selectedHasProject: true,
      selectedHasOther: false,
      archivedHasProject: true,
      archivedHasOther: true,
    })
  })
})

describe('project overview routes', () => {
  const { handler, dispose } = openProjectRoutes()
  const requestFixture = makeRequestFixture(handler)

  afterAll(dispose)

  test('renders the selected project and its flow tables without JavaScript', async () => {
    const response = await requestFixture()(overviewPath)

    expect({ status: response.status, cache: response.headers.get('cache-control') }).toStrictEqual({
      status: HTTP_OK,
      cache: 'private, no-store',
    })

    const html = await response.text()

    expect(html).toMatch(/<title\b[^>]*>Project · Projektor<\/title>/u)

    const captions = html.matchAll(/<caption\b[^>]*>(?<text>[^<]+)<\/caption>/gu)

    expect(Array.from(captions, ({ groups }) => groups?.text)).toStrictEqual([
      'Throughput',
      'Cumulative flow by status',
    ])
  })

  test('saves a project description and renders the submitted text as text', async () => {
    const request = requestFixture()
    const result = await request('/projects/description', projectForm({ description: ' A <b>plain</b> description. ' }))

    expect(result.status).toBe(REDIRECT_STATUS)

    const response = await request(overviewPath)
    const html = await response.text()

    expect(html).toMatch(/<textarea\b[^>]*>A &lt;b&gt;plain&lt;\/b&gt; description\.<\/textarea>/u)
    expect(html).not.toMatch(/<b[\s>]/u)
  })

  test('archives and restores a project from a same-origin form', async () => {
    const request = requestFixture()
    const beforeResponse = await request(overviewPath)
    const before = await beforeResponse.text()

    expect(before).toContain(
      'Archiving hides this project from shared views. Its issues, wiki pages, and attachments are kept.',
    )

    const archive = await request('/projects/archive', projectForm({ operation: 'archive' }))
    const archivedResponse = await request(overviewPath)
    const archived = await archivedResponse.text()

    expect({
      status: archive.status,
      hasUnarchive: archived.includes('Unarchive project'),
      hasRestoreHint: archived.includes('Restoring returns this project and its content to shared views.'),
    }).toStrictEqual({
      status: REDIRECT_STATUS,
      hasUnarchive: true,
      hasRestoreHint: true,
    })

    const restore = await request('/projects/archive', projectForm({ operation: 'restore' }))

    expect(restore.status).toBe(REDIRECT_STATUS)

    const restored = await request(overviewPath)

    await expect(restored.text()).resolves.toContain('Archive project')
  })
})

describe('project overview route guards', () => {
  const { handler, dispose } = openProjectRoutes()
  const requestFixture = makeRequestFixture(handler)

  afterAll(dispose)

  test('hides project editing controls for workspace members', async () => {
    const request = requestFixture('member')
    const response = await request(overviewPath)

    expect(response.status).toBe(HTTP_OK)
    await expect(response.text()).resolves.not.toContain('Edit project')
  })

  test('requires an explicit archive operation rather than assuming restore', async () => {
    const request = requestFixture()
    await request('/projects/archive', projectForm({ operation: 'archive' }))
    const missing = await request('/projects/archive', projectForm({ archived: 'false' }))

    expect(missing.status).toBe(HTTP_BAD_REQUEST)

    const stillArchived = await request(overviewPath)

    await expect(stillArchived.text()).resolves.toContain('Unarchive project')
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
