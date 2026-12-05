import { Iterable, Effect } from 'effect'
import { renderToStaticMarkup } from 'react-dom/server'
import type { MockInstance } from 'vite-plus/test'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { resetProvisioningCacheForTests } from '#commands/provisioning.ts'
import { asciiCaseInsensitiveSource } from '#contracts/ascii-case.ts'
import type { RequestScope } from '#core/web/scope.ts'
import { resetAuthCachesForTests } from '#services/authentication.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'
import { testEnvironment } from '@/server/test/resources.ts'
import { createTestDatabase } from '@/test/database.ts'
import { renderedComponent } from '@/test/rendered-component.ts'

import { FeedbackDetailClient } from './feedback-detail-client.tsx'
import { renderFeedback, renderFeedbackDetail } from './server.tsx'

const FEEDBACK_QUERY_PATTERN = new RegExp(
  `${asciiCaseInsensitiveSource('from')}\\s+["\`]?${asciiCaseInsensitiveSource('feedback')}["\`]?\\s`,
  'u',
)

vi.mock(import('./actions.ts'), () => ({}))
const workspace = { id: 'workspace', name: 'Team', slug: 'team', role: 'owner' as const }
const project = {
  id: 'actual',
  key: 'ACT',
  name: 'Actual',
  // oxlint-disable-next-line unicorn/no-null -- The project has no slug in the legacy DTO.
  slug: null,
  // oxlint-disable-next-line unicorn/no-null -- The project has no description in the DTO.
  description: null,
  workspace_id: 'workspace',
  workspace_name: 'Team',
  workspace_slug: 'team',
  open_issue_count: 0,
  backlog_issue_count: 0,
  // oxlint-disable-next-line unicorn/no-null -- The project is not archived.
  archived_at: null,
  created_at: 1,
  updated_at: 1,
}
const scope: RequestScope = {
  user: { id: 'user', name: 'Alice', email: 'alice@example.test' },
  workspaces: [workspace],
  projects: [project],
  selection: { kind: 'workspace', workspace },
}
const databases: ReturnType<typeof createTestDatabase>[] = []
const fixture = async function fixture(currentScope = scope): Promise<
  ReturnType<typeof createTestDatabase> & {
    execute: MockInstance<typeof fetch>
    run: <T, E>(effect: Effect.Effect<T, E, RequestServices>) => Promise<T>
  }
> {
  resetAuthCachesForTests()
  resetProvisioningCacheForTests()
  const database = createTestDatabase()
  databases.push(database)
  database.sqlite.exec(`
		INSERT INTO users (id,email,name,created_at) VALUES ('user','alice@example.test','Alice',1);
		INSERT INTO workspaces (id,name,slug,created_at) VALUES ('workspace','Team','team',1),('foreign','Foreign','foreign',1);
		INSERT INTO workspace_members (workspace_id,user_id,role,joined_at) VALUES ('workspace','user','owner',1);
		INSERT INTO projects (id,workspace_id,name,key,created_at,updated_at) VALUES ('actual','workspace','Actual','ACT',1,1),('outside','workspace','Outside','OUT',1,1),('foreign-project','foreign','Private','PRIV',1,1);
		INSERT INTO feedback_sources (id,token_hash,workspace_id,project_id,name,description,is_active,allowed_origins,created_by,created_at) VALUES
			('source','0123456789abcdef-secret','workspace','actual','Customer feedback','Tell us',1,'["https://example.test"]','user',1),
			('hidden','hiddenhash','workspace','outside','Hidden source',NULL,1,NULL,'user',1),
			('foreign-source','foreignhash','foreign','foreign-project','Private source',NULL,1,NULL,'user',1);
		INSERT INTO feedback (id,source_id,workspace_id,project_id,rating,rating_scale,body,app_version,status,created_at) VALUES
			('row','source','workspace','actual',5,'five_star','Useful customer comment','v1','new',1),
			('reviewed','source','workspace','actual',1,'thumbs','Reviewed comment','v2','reviewed',2);
	`)
  const execute = vi.spyOn(globalThis, 'fetch')
  const request = new Request('https://app.test/feedback')
  const services = await runTestEffect(makeRequestServices(request, testEnvironment(database.db, 'alice@example.test')))
  const authenticated = await runTestEffect(services.scope({ workspaceHint: 'team' }))
  expect(authenticated.user.id).toBe(currentScope.user.id)
  const run = async function run<T, E>(effect: Effect.Effect<T, E, RequestServices>): Promise<T> {
    return runTestEffect(effect.pipe(Effect.provideService(RequestServices, services)))
  }
  return { ...database, execute, run }
}

const tearDown = (): void => {
  Iterable.forEach(databases.splice(0), (database) => {
    database.close()
  })
}

describe('feedback request-local database SSR', () => {
  afterEach(tearDown)

  test('requires a project for grid without reading API or DB', async () => {
    const testFixture = await fixture()
    const prepare = vi.spyOn(testFixture.db, 'prepare')
    const page = await testFixture.run(renderFeedback(scope, new URL('https://app.test/feedback')))
    expect(renderToStaticMarkup(page)).toContain('Choose a project')
    expect(prepare).not.toHaveBeenCalled()
    expect(testFixture.execute).not.toHaveBeenCalled()
  })

  test('derives source project independently of URL and preserves canonical DTOs without exposing credentials', async () => {
    const testFixture = await fixture()
    const detail = renderFeedbackDetail(
      scope,
      new URL('https://app.test/feedback/view?sourceId=source&projectId=wrong&status=new&tab=summary'),
    )
    const node = renderedComponent(await testFixture.run(detail), FeedbackDetailClient)
    expect(node.props).toMatchObject({ projectId: 'actual', initialStatus: 'new', initialTab: 'summary' })
    expect(node.props.initialRows.map((row) => row.id)).toStrictEqual(['row'])
    expect(node.props).toMatchObject({
      initialSource: {
        isActive: true,
        allowedOrigins: ['https://example.test'],
        tokenPreview: '0123456789ab…',
      },
      initialSummary: {
        totalCount: 2,
        versions: [
          // oxlint-disable-next-line unicorn/no-null -- Thumb ratings do not have a five-star average.
          { appVersion: 'v2', avgFiveStar: null, thumbsUpPct: 100 },
          // oxlint-disable-next-line unicorn/no-null -- Five-star ratings do not have a thumbs-up percentage.
          { appVersion: 'v1', avgFiveStar: 5, thumbsUpPct: null },
        ],
      },
    })
    expect(JSON.stringify(node.props)).not.toContain('abcdef-secret')
    expect(testFixture.execute).not.toHaveBeenCalled()
  })

  test('checks source project catalog before loading protected sources or feedback', async () => {
    const testFixture = await fixture()
    testFixture.sqlite.exec("UPDATE projects SET archived_at = 1 WHERE id = 'outside'")
    const prepare = vi.spyOn(testFixture.db, 'prepare')
    const node = await testFixture.run(
      renderFeedbackDetail(scope, new URL('https://app.test/feedback'), {
        sourceId: 'hidden',
      }),
    )
    expect(renderToStaticMarkup(node)).toContain('Feedback source not found')
    expect(prepare.mock.calls.map(([sql]) => sql).filter((sql) => FEEDBACK_QUERY_PATTERN.test(sql))).toHaveLength(0)
  })

  test("does not resolve another workspace's source", async () => {
    const testFixture = await fixture()
    const page = await testFixture.run(
      renderFeedbackDetail(scope, new URL('https://app.test/feedback?id=foreign-source')),
    )
    expect(renderToStaticMarkup(page)).toContain('Feedback source not found')
  })
})

describe('feedback grid scope and validation', () => {
  afterEach(tearDown)

  test('retains source-management admin policy before grid reads', async () => {
    const member = { ...workspace, role: 'member' as const }
    const memberScope: RequestScope = {
      ...scope,
      workspaces: [member],
      selection: { kind: 'project', workspace: member, project },
    }
    const testFixture = await fixture(memberScope)
    const prepare = vi.spyOn(testFixture.db, 'prepare')
    const operation = testFixture.run(renderFeedback(memberScope, new URL('https://app.test/feedback')))
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 403 })
    expect(prepare).not.toHaveBeenCalled()
  })

  test('rejects malformed URL status as a validation error', async () => {
    const testFixture = await fixture()
    const operation = testFixture.run(
      renderFeedbackDetail(scope, new URL('https://app.test/feedback?id=source&status=unknown')),
    )
    await expect(operation).rejects.toHaveProperty('_tag', 'ScopeError')
    await expect(operation).rejects.toMatchObject({ status: 400 })
  })

  test('redacts malformed stored source metadata without exposing driver or credential details', async () => {
    const testFixture = await fixture()
    testFixture.sqlite
      .prepare("UPDATE feedback_sources SET allowed_origins = ? WHERE id = 'source'")
      .run('private invalid JSON')
    const result = await testFixture.run(
      renderFeedback(
        { ...scope, selection: { kind: 'project', workspace, project } },
        new URL('https://app.test/feedback'),
      ).pipe(Effect.catch((error) => Effect.succeed(error))),
    )
    expect(result).toHaveProperty('_tag', 'ApiError')
    expect(result).toMatchObject({ message: 'An unexpected error occurred.', status: 500 })
    expect(JSON.stringify(result)).not.toContain('private invalid JSON')
  })

  test('renders original grid cards from DB initial DTOs', async () => {
    const testFixture = await fixture()
    const node = await testFixture.run(
      renderFeedback(
        { ...scope, selection: { kind: 'project', workspace, project } },
        new URL('https://app.test/feedback'),
      ),
    )
    const html = renderToStaticMarkup(node)
    expect(html).toContain('Customer feedback')
    expect(html).toContain('2 total')
    expect(html).toContain('workspace=team')
  })
})
