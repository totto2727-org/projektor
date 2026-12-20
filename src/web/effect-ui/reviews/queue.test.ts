import { assert, describe, expect, test } from '@effect/vitest'
import { Effect, Predicate } from 'effect'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { TestHost } from 'effect/ui/testing'

import { HTTP_BAD_REQUEST } from '#contracts/http-status.ts'
import type { ReviewFilter } from '#contracts/review-targets.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { browserRequest } from '@/core.ts'
import { readIssuePage } from '@/effect-ui/issues/data.ts'
import type { IssuePage } from '@/effect-ui/issues/data.ts'
import { fixture, readPage } from '@/effect-ui/issues/test-fixture.ts'
import { project, workspace } from '@/features/issues/test/fixtures.ts'

import { ReviewTargetsSummary } from './queue-ui.ts'
import { readReviewQueueSearch } from './queue.ts'

const projectList = '/issues?workspace=workspace&projectId=project-a'
const queue = '/issues?workspace=workspace&review=in_review'
const fixtureLabel = 'Review fixture'

const reviewFixture = (): ReturnType<typeof fixture> => {
  const database = fixture()
  database.insertIssue({ id: 'fixing-issue', title: `${fixtureLabel} fixing`, number: 2, createdAt: 5 })
  database.insertIssue({
    id: 'changes-issue',
    title: `${fixtureLabel} changes`,
    number: 2,
    projectId: 'project-b',
    createdAt: 6,
  })
  database.insertIssue({ id: 'done-issue', title: `${fixtureLabel} done target`, number: 3, createdAt: 7 })
  database.insertIssue({ id: 'ordinary-issue', title: `${fixtureLabel} ordinary`, number: 4, createdAt: 8 })
  database.sqlite.exec(`
    UPDATE attachments SET review_status = 'fixing' WHERE id = 'file-a';
    UPDATE issues SET title = '${fixtureLabel} assigned' WHERE id = 'issue-a';
    UPDATE issues SET title = '${fixtureLabel} unassigned' WHERE id = 'issue-b';
    UPDATE issues SET title = '${fixtureLabel} hidden' WHERE id = 'hidden-issue';
    UPDATE issues SET title = '${fixtureLabel} other workspace' WHERE id = 'other-issue';
    UPDATE issues_fts SET title = (SELECT title FROM issues WHERE id = issue_id);
    WITH targets(issueId, workspaceId, status, label) AS (VALUES
      ('issue-a', 'workspace-a', 'in_review', 'Review this'),
      ('issue-b', 'workspace-a', 'in_review', 'Second project target'),
      ('hidden-issue', 'workspace-a', 'in_review', 'Not visible'),
      ('other-issue', 'workspace-b', 'in_review', 'Other workspace target'),
      ('fixing-issue', 'workspace-a', 'fixing', 'Fix this'),
      ('changes-issue', 'workspace-a', 'changes_requested', 'Changes needed'),
      ('done-issue', 'workspace-a', 'done', 'Finished work'))
    INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at,review_status)
    SELECT 'target-' || issueId,workspaceId,'url','',label,'text/uri-list',0,'https://example.test/' || issueId,'issue',issueId,'user-a',2,status FROM targets;
  `)
  return database
}

const corePage = async (database: ReturnType<typeof fixture>, query: URLSearchParams): Promise<IssuePage> => {
  const { core, request } = await runTestEffect(database.services())
  return runTestEffect(readIssuePage({ core, request: browserRequest(request) }, workspace, query))
}

const search = async (
  database: ReturnType<typeof fixture>,
  review: ReviewFilter,
  selected?: typeof project,
): Promise<string[]> => {
  const { core, request } = await runTestEffect(database.services())
  const result = await runTestEffect(
    readReviewQueueSearch(
      { core, request: browserRequest(request) },
      { workspace, project: selected, query: { review, q: fixtureLabel } },
    ),
  )
  assert(Predicate.isNotNullish(result))
  return result.map(({ id }) => id).toSorted()
}

const inReview = new URLSearchParams({ review: 'in_review' })

describe('native workspace review queue', () => {
  test('excludes ungranted and other-workspace issues and immediately honors revoked grants', async () => {
    const database = reviewFixture()
    const projectPage = await readPage(database.request(projectList))

    expect(projectPage).toContain('表示範囲: A · Project A')

    const workspacePath = `${queue}&view=list`
    const before = await corePage(database, inReview)

    expect(before.items.map(({ id }) => id)).toStrictEqual(['issue-b', 'issue-a'])

    database.sqlite.exec("DELETE FROM group_project_grants WHERE group_id = 'group-a' AND project_id = 'project-b'")
    const after = await corePage(database, inReview)

    expect(after.items.map(({ id }) => id)).toStrictEqual(['issue-a'])

    const rendered = await readPage(database.request(workspacePath))

    expect({
      visible: rendered.includes(`${fixtureLabel} assigned`),
      scope: rendered.includes('表示範囲: アクセスできる全プロジェクト'),
      revoked: rendered.includes(`${fixtureLabel} unassigned`),
      hidden: rendered.includes(`${fixtureLabel} hidden`),
      foreign: rendered.includes(`${fixtureLabel} other workspace`),
    }).toStrictEqual({ visible: true, scope: true, revoked: false, hidden: false, foreign: false })
  })

  test('links the named review summary to the focused issue tab and counts additional active targets', async () => {
    expect.hasAssertions()

    const database = reviewFixture()
    const { items } = await corePage(database, inReview)
    const issue = items.find(({ id }) => id === 'issue-a')
    assert(Predicate.isNotNullish(issue))
    const program = Effect.gen(function* () {
      const summary = yield* HtmlPlay.make(ReviewTargetsSummary, { ...issue, workspaceSlug: workspace.slug })
      const link = HtmlLocator.role('link', { name: 'Review targets: Review this +1 (レビュー中)' })

      expect(summary.root.get(link)).toMatchObject({
        attrs: {
          href: '/projects/A/issues/1/review-fixture-assigned?workspace=workspace&tab=review-targets#review-targets',
        },
      })
    })
    const host = TestHost.layer()
    // oxlint-disable-next-line rules/no-effect-provide -- Exercise the review queue interaction inside this Effect UI test host.
    await runTestEffect(program.pipe(Effect.scoped, Effect.provide(host)))
  })

  test('continues the exact filtered issue set with the cursor returned by Core', async () => {
    const database = reviewFixture()
    const query = new URLSearchParams({ review: 'in_review', limit: '1' })
    const first = await corePage(database, query)
    const { nextCursor } = first
    assert(Predicate.isString(nextCursor))

    expect(first.items.map(({ id }) => id)).toStrictEqual(['issue-b'])

    query.set('cursor', nextCursor)
    const second = await corePage(database, query)

    expect(second.items.map(({ id }) => id)).toStrictEqual(['issue-a'])
    expect(Predicate.isNullish(second.nextCursor)).toBe(true)
  })

  test('intersects exact search results with both review status and explicit project scope', async () => {
    const database = reviewFixture()
    const results = {
      inReview: await search(database, 'in_review'),
      active: await search(database, 'active'),
      changes: await search(database, 'changes_requested'),
      projectActive: await search(database, 'active', project),
    }

    expect(results).toStrictEqual({
      inReview: ['issue-a', 'issue-b'],
      active: ['changes-issue', 'fixing-issue', 'issue-a', 'issue-b'],
      changes: ['changes-issue'],
      projectActive: ['fixing-issue', 'issue-a'],
    })
  })

  test('rejects a completed-target filter instead of converting it to all issues', async () => {
    const { request } = reviewFixture()
    const invalid = await request(`/issues?workspace=workspace&review=done&q=${encodeURIComponent(fixtureLabel)}`)

    expect(invalid.status).toBe(HTTP_BAD_REQUEST)
  })
})
