import { cleanup, render, screen, within } from '@testing-library/react'
// @vitest-environment jsdom
import { Iterable } from 'effect'
import { renderToStaticMarkup } from 'react-dom/server'
import { assert, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'

import { issue, project, scope, secondProject, workspace } from '@/features/issues/test/fixtures.ts'

import { IssueReviewNavigation } from './issue-review-navigation.tsx'
import { IssuesPage } from './issues-page.tsx'
import type { IssuesInitialData } from './issues-page.tsx'

vi.mock(import('@/features/issues/components/issue-list.tsx'), () => ({
  IssueList: ({ initialData }: { initialData: IssuesInitialData }) => (
    <ul aria-label='Canonical issues'>
      {initialData.page.items.map((entry) => (
        <li key={entry.id}>{entry.title}</li>
      ))}
    </ul>
  ),
}))

const renderView = function renderView(element: Parameters<typeof render>[0]): void {
  onTestFinished(cleanup)
  render(element)
}

const route = {
  pathname: '/issues',
  search:
    '?workspace=workspace&projectId=project-a&project=A&q=release+%26+review&cursor=older&view=board&assignee=someone&epic=epic-a&sprintId=sprint-a&review=active',
}

const VIEW_ROUTES = (['backlog', 'board', 'list'] as const).map((view) => ({
  view,
  route: { pathname: '/issues', search: `?workspace=workspace&view=${view}&cursor=old` },
}))
const WORKSPACE_ROUTE = { pathname: '/issues', search: '?workspace=workspace' }
const OLD_WORKSPACE_ROUTE = { pathname: '/issues', search: '?workspace=old&projectId=project-a' }
const CROSS_PROJECT_ROUTE = { pathname: '/issues', search: '?workspace=workspace&review=in_review' }

describe('review filter links', () => {
  test.each([
    // oxlint-disable-next-line unicorn/no-null -- A missing review query is returned by URLSearchParams as null.
    ['All issues', null, 'board'],
    ['レビュー中', 'in_review', 'list'],
    ['修正中', 'fixing', 'list'],
    ['要修正', 'changes_requested', 'list'],
    ['未完了の対象', 'active', 'list'],
  ] as const)(
    'makes %s a native server navigation that clears pagination and preserves normal query scope',
    (label, review, expectedView) => {
      expect.hasAssertions()
      renderView(<IssueReviewNavigation route={route} workspaceSlug={workspace.slug} project={project} />)
      const link = screen.getByRole('link', { name: label })
      const linkHref = link.getAttribute('href')
      assert.exists(linkHref, 'Expected a link destination')
      const next = new URL(linkHref, 'https://frontend.test')
      expect(link.tagName).toBe('A')
      expect(next.pathname).toBe('/issues')
      expect(next.searchParams.get('review')).toBe(review)
      expect(next.searchParams.has('cursor')).toBe(false)
      expect(next.searchParams.get('view')).toBe(expectedView)
    },
  )

  test.each(['All issues', 'レビュー中', '修正中', '要修正', '未完了の対象'])(
    'preserves authorized scope while navigating through %s',
    (label) => {
      expect.hasAssertions()
      renderView(<IssueReviewNavigation route={route} workspaceSlug={workspace.slug} project={project} />)
      const link = screen.getByRole('link', { name: label })
      link.focus()
      expect(document.activeElement).toBe(link)
      const href = link.getAttribute('href')
      assert.exists(href, 'Expected a link destination')
      const next = new URL(href, 'https://frontend.test')
      Iterable.forEach(['workspace', 'projectId', 'project', 'q', 'assignee', 'epic', 'sprintId'], (key) => {
        expect(next.searchParams.get(key)).toBe(new URLSearchParams(route.search).get(key))
      })
    },
  )

  test.each(VIEW_ROUTES)(
    'enters every review filter in paginated list view from $view without retaining a stale cursor',
    ({ view, route: selectedRoute }) => {
      expect.hasAssertions()
      renderView(
        <IssueReviewNavigation
          route={selectedRoute}
          workspaceSlug={workspace.slug}
          // oxlint-disable-next-line unicorn/no-null -- Workspace-wide navigation has no project selection.
          project={null}
        />,
      )
      Iterable.forEach(within(screen.getByRole('navigation')).getAllByRole('link'), (link) => {
        const linkHref = link.getAttribute('href')
        assert.exists(linkHref, 'Expected a link destination')
        const url = new URL(linkHref, 'https://frontend.test')
        const expectedViews = new Map([
          ['All issues', view],
          ['レビュー中', 'list'],
          ['修正中', 'list'],
          ['要修正', 'list'],
          ['未完了の対象', 'list'],
        ])
        expect(url.searchParams.get('view')).toBe(expectedViews.get(link.textContent))
        expect(url.searchParams.has('cursor')).toBe(false)
      })
    },
  )
})

const reviewCases = [
  ['', 'All issues'],
  ['in_review', 'レビュー中'],
  ['fixing', '修正中'],
  ['changes_requested', '要修正'],
  ['active', '未完了の対象'],
  ['done', 'All issues'],
  ['unrecognized', 'All issues'],
].map(([review, label]) => ({
  review,
  label,
  route: {
    pathname: '/issues',
    search: `?${new URLSearchParams({ workspace: workspace.slug, ...(review ? { review } : {}) })}`,
  },
}))

describe('current review filter', () => {
  test.each(reviewCases)(
    'marks only the URL-owned $review filter as the current page',
    ({ route: selectedRoute, label }) => {
      renderView(
        <IssueReviewNavigation
          route={selectedRoute}
          workspaceSlug={workspace.slug}
          // oxlint-disable-next-line unicorn/no-null -- Workspace-wide navigation has no project selection.
          project={null}
        />,
      )
      const navigation = screen.getByRole('navigation', { name: 'レビューステータスで課題を絞り込む' })
      expect(
        within(navigation)
          .getAllByRole('link')
          .filter((link) => link.getAttribute('aria-current') === 'page')
          .map((link) => link.textContent),
      ).toStrictEqual([label])
    },
  )
})

describe('cross-project review scope', () => {
  test('offers cross-project review navigation that cannot inherit project, assignee, epic, sprint or search confinement', () => {
    renderView(<IssueReviewNavigation route={route} workspaceSlug='team space' project={project} />)
    const link = screen.getByRole('link', { name: '全プロジェクトのレビュー' })
    const linkHref = link.getAttribute('href')
    assert.exists(linkHref, 'Expected a link destination')
    const url = new URL(linkHref, 'https://frontend.test')
    expect(url.pathname).toBe('/issues')
    expect([...url.searchParams.entries()]).toStrictEqual([
      ['workspace', 'team space'],
      ['review', 'in_review'],
      ['view', 'list'],
    ])
    expect(screen.getByText('表示範囲: A · Project A')).toBeInstanceOf(Element)
    expect(screen.queryByText('表示範囲: アクセスできる全プロジェクト')).toBeNull()
  })

  test('labels the workspace-wide scope prominently and puts reviewing first among the review filters', () => {
    expect.hasAssertions()
    renderView(
      <IssueReviewNavigation
        route={WORKSPACE_ROUTE}
        workspaceSlug={workspace.slug}
        // oxlint-disable-next-line unicorn/no-null -- Workspace-wide navigation has no project selection.
        project={null}
      />,
    )
    expect(screen.getByText('表示範囲: アクセスできる全プロジェクト')).toBeInstanceOf(Element)
    expect(screen.queryByRole('link', { name: '全プロジェクトのレビュー' })).toBeNull()
    const navigation = screen.getByRole('navigation')
    expect(
      within(navigation)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual(['All issues', 'レビュー中', '修正中', '要修正', '未完了の対象'])
    expect(navigation.className).toContain('flex-wrap')
    Iterable.forEach(within(navigation).getAllByRole('link'), (link) => {
      expect(link.className).toContain('min-h-[44px]')
      const linkHref = link.getAttribute('href')
      assert.exists(linkHref, 'Expected a link destination')
      expect(new URL(linkHref, 'https://frontend.test').searchParams.has('projectId')).toBe(false)
    })
  })
})

describe('canonical workspace navigation', () => {
  test('uses the canonical workspace when the incoming route contains an obsolete workspace selector', () => {
    expect.hasAssertions()
    renderView(<IssueReviewNavigation route={OLD_WORKSPACE_ROUTE} workspaceSlug='current' project={project} />)
    Iterable.forEach(screen.getAllByRole('link'), (link) => {
      const linkHref = link.getAttribute('href')
      assert.exists(linkHref, 'Expected a link destination')
      expect(new URL(linkHref, 'https://frontend.test').searchParams.get('workspace')).toBe('current')
    })
  })

  test('renders readable scope and complete native review navigation without JavaScript', () => {
    const html = renderToStaticMarkup(
      <IssueReviewNavigation route={route} workspaceSlug={workspace.slug} project={project} />,
    )
    const document = new DOMParser().parseFromString(html, 'text/html')
    expect(document.body.textContent).toContain('表示範囲: A · Project A')
    expect(document.querySelectorAll('nav a')).toHaveLength(5)
    expect(document.querySelector('nav a[aria-current="page"]')?.textContent).toBe('未完了の対象')
    const review = [...document.querySelectorAll('nav a')].find((link) => link.textContent === 'レビュー中')
    const linkHref = review?.getAttribute('href')
    assert.exists(linkHref, 'Expected a link destination')
    expect(new URL(linkHref, 'https://frontend.test').searchParams.get('review')).toBe('in_review')
    expect(document.querySelector('button, select')).toBeNull()
  })
})

const CROSS_PROJECT_INITIAL_DATA: IssuesInitialData = {
  currentUserId: scope.user.id,
  view: 'list',
  page: {
    items: [
      issue({ title: 'Project A result' }),
      issue({ id: 'issue-b', title: 'Project B result', project_id: secondProject.id }),
    ],
  },
  statuses: [],
  taskTypes: [],
  // oxlint-disable-next-line unicorn/no-null -- SSR has no selected project in workspace-wide mode.
  project: null,
  projects: [project, secondProject],
  epics: [],
  sprints: [],
  // oxlint-disable-next-line unicorn/no-null -- No sprint is selected in the SSR seed.
  sprintDetail: null,
  // oxlint-disable-next-line unicorn/no-null -- Search has not been performed in this seed.
  search: { query: '', results: null },
}

describe('cross-project issue results', () => {
  test('integrates scope and review navigation above canonical cross-project issue results without filtering them in React', () => {
    renderView(
      <IssuesPage
        scope={scope}
        route={CROSS_PROJECT_ROUTE}
        workspaceSlug={workspace.slug}
        initialData={CROSS_PROJECT_INITIAL_DATA}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Issues' })).toBeInstanceOf(Element)
    expect(screen.getByText('表示範囲: アクセスできる全プロジェクト')).toBeInstanceOf(Element)
    expect(screen.getByRole('link', { name: 'レビュー中' }).getAttribute('aria-current')).toBe('page')
    expect(
      within(screen.getByRole('list', { name: 'Canonical issues' }))
        .getAllByRole('listitem')
        .map((entry) => entry.textContent),
    ).toStrictEqual(['Project A result', 'Project B result'])
  })
})
