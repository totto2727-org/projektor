// @vitest-environment jsdom

import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { Array } from 'effect'
import { useCallback } from 'react'
import { assert, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { createIssue, readIssuePage, searchIssues, updateIssue } from './actions.ts'
import { IssueBulkProvider, IssueSelectionControl } from './components/issue-list/bulk-actions.tsx'
import { useSavedViews } from './components/issue-list/use-saved-views.ts'
import type { SavedViewFilters } from './components/saved-views.ts'
import { comment, issue, project, scope, secondProject, statuses, taskTypes, workspace } from './test/fixtures.ts'
import { useUnsavedUnloadGuard } from './utils/use-unsaved-unload-guard.ts'
import { EpicsPage } from './views/epics-page.tsx'
import type { EpicsInitialData } from './views/epics-page.tsx'
import { IssueDetailPage } from './views/issue-detail-page.tsx'
import type { IssueDetailInitialData } from './views/issue-detail-page.tsx'
import { IssuesPage } from './views/issues-page.tsx'
import type { IssuesInitialData, IssuesRoute } from './views/issues-page.tsx'

const { installIssueMatchMedia } = await vi.hoisted(async () => import('./test/browser.ts'))

vi.mock(import('./components/lazy-markdown-editor.tsx'), () => ({
  IssueMarkdownEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => {
    const handleChange = useCallback(
      (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
        onChange(event.currentTarget.value)
      },
      [onChange],
    )
    return <textarea aria-label='Markdown editor' value={value} onChange={handleChange} />
  },
}))
const listData = function listData(): IssuesInitialData {
  return {
    currentUserId: scope.user.id,
    view: 'list',
    // oxlint-disable-next-line unicorn/no-null -- The last SSR issue page has no next cursor.
    page: { items: [issue()], nextCursor: null, total: 1 },
    statuses,
    taskTypes,
    // oxlint-disable-next-line unicorn/no-null -- Workspace-wide SSR has no selected project.
    project: null,
    projects: [project, secondProject],
    epics: [],
    sprints: [],
    // oxlint-disable-next-line unicorn/no-null -- No sprint is selected in the SSR seed.
    sprintDetail: null,
    // oxlint-disable-next-line unicorn/no-null -- Search has not yet produced a result.
    search: { query: '', results: null },
  }
}
const detailData = function detailData(): IssueDetailInitialData {
  return {
    issue: issue(),
    comments: [comment],
    links: [],
    attachments: [],
    statuses,
    taskTypes,
    members: [scope.user],
    // oxlint-disable-next-line unicorn/no-null -- The issue has no parent in the SSR detail DTO.
    parent: null,
    children: [],
    currentUserId: scope.user.id,
  }
}

const issuesView = (route: IssuesRoute, initialData: IssuesInitialData): React.JSX.Element => (
  <IssuesPage scope={scope} route={route} workspaceSlug={workspace.slug} initialData={initialData} />
)
const detailView = (requestScope: typeof scope, initialData: IssueDetailInitialData): React.JSX.Element => (
  <IssueDetailPage scope={requestScope} workspaceSlug={workspace.slug} initialData={initialData} />
)
const projectScope = (): typeof scope => ({ ...scope, selection: { kind: 'project', workspace, project } })
const epicsView = (requestScope: typeof scope, initialData: EpicsInitialData): React.JSX.Element => (
  <EpicsPage scope={requestScope} workspaceSlug={workspace.slug} initialData={initialData} />
)

describe('canonical issues SSR refresh', () => {
  beforeEach(installIssueMatchMedia)

  test('updates loaded rows and lookups without mount fetching or losing an unsaved create form', async () => {
    expect.hasAssertions()
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    const route = { pathname: '/issues', search: '?workspace=workspace' }
    const data = listData()
    const view = render(issuesView(route, data))
    fireEvent.click(screen.getByRole('button', { name: /New issue/u }))
    const dialog = screen.getByRole('dialog', { name: 'Create new issue' })
    const title = within(dialog).getByPlaceholderText('Issue title')
    fireEvent.input(title, { target: { value: 'Unsaved create title' } })
    view.rerender(
      issuesView(route, {
        ...data,
        page: {
          items: [issue({ id: 'issue-b', title: 'Canonical replacement' })],
          // oxlint-disable-next-line unicorn/no-null -- The refreshed page has no next cursor.
          nextCursor: null,
          total: 1,
        },
        // oxlint-disable-next-line unicorn/no-null -- The added status has no configured color.
        statuses: [...statuses, { id: 'review', key: 'review', name: 'Review', category: 'started', color: null }],
      }),
    )
    await waitFor(() => {
      expect(screen.getAllByText('Canonical replacement').length).toBeGreaterThan(0)
    })
    expect(within(screen.getByRole('dialog')).getByPlaceholderText<HTMLInputElement>('Issue title').value).toBe(
      'Unsaved create title',
    )
    expect(screen.queryByText('Original issue')).toBeNull()
    // Effront can publish canonical props before the creation proxy resolves.
    // A late mutation completion must never replace authoritative SSR rows.
    vi.mocked(createIssue).mockResolvedValueOnce({ ok: true, value: { id: 'issue-b', number: 1 } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create issue' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(screen.getAllByText('Canonical replacement').length).toBeGreaterThan(0)
    expect(screen.queryByText('Unsaved create title')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('updates authoritative description and comments while preserving unsaved title editing', async () => {
    expect.hasAssertions()
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    sessionStorage.clear()
    const data = detailData()
    const view = render(detailView(scope, data))
    fireEvent.click(screen.getByTitle('Edit title'))
    const title = screen.getByDisplayValue('Original issue')
    fireEvent.input(title, { target: { value: 'Unsaved edited title' } })
    view.rerender(
      detailView(scope, {
        ...data,
        issue: issue({ title: 'Server canonical title', body: '**Canonical description**' }),
        comments: [{ ...comment, body: 'Canonical comment' }],
      }),
    )
    await waitFor(() => {
      expect(screen.getByText('Canonical description')).toBeInstanceOf(Element)
    })
    expect(screen.getByText('Canonical comment')).toBeInstanceOf(Element)
    expect(screen.getByDisplayValue('Unsaved edited title')).toBeInstanceOf(Element)
    fireEvent.input(screen.getByPlaceholderText('Add a comment…'), {
      target: { value: 'Private unsent comment' },
    })
    view.rerender(detailView({ ...scope, user: { ...scope.user, id: 'user-b' } }, { ...data, currentUserId: 'user-b' }))
    await waitFor(() => {
      expect(screen.getByPlaceholderText<HTMLTextAreaElement>('Add a comment…').value).toBe('')
    })
    view.rerender(detailView(scope, data))
    await waitFor(() => {
      expect(screen.getByDisplayValue('Private unsent comment')).toBeInstanceOf(Element)
    })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('canonical epic refresh and issue navigation', () => {
  beforeEach(installIssueMatchMedia)

  test('renders canonical refreshed epics after creation without any browser primary query', async () => {
    expect.hasAssertions()
    const initialData: EpicsInitialData = {
      page: {
        items: [issue({ type_key: 'epic', type_id: 'epic-type' })],
        // oxlint-disable-next-line unicorn/no-null -- The refreshed page has no next cursor.
        nextCursor: null,
        total: 1,
      },
      statuses,
      taskTypes,
      project,
      projects: [project],
      search: '?workspace=workspace&projectId=project-a',
    }
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    vi.mocked(createIssue).mockResolvedValue({ ok: true, value: { id: 'created', number: 2 } })
    const view = render(epicsView(projectScope(), initialData))
    expect(fetch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /New Epic/u }))
    fireEvent.input(screen.getByPlaceholderText('Epic title'), {
      target: { value: 'Created epic' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create Epic' }))
    await waitFor(() => {
      expect(createIssue).toHaveBeenCalledOnce()
    })
    view.rerender(
      epicsView(projectScope(), {
        ...initialData,
        page: {
          items: [
            issue({ id: 'epic-first', title: 'First refreshed epic', type_key: 'epic' }),
            issue({ id: 'epic-last', title: 'Last refreshed epic', type_key: 'epic' }),
          ],
          // oxlint-disable-next-line unicorn/no-null -- The refreshed page has no next cursor.
          nextCursor: null,
          total: 2,
        },
      }),
    )
    expect(screen.getAllByText('Last refreshed epic').length).toBeGreaterThan(0)
    expect(screen.getAllByText('First refreshed epic').length).toBeGreaterThan(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(readIssuePage).not.toHaveBeenCalled()
  })
})

describe('canonical issue search and pagination', () => {
  beforeEach(installIssueMatchMedia)

  test('submits canonical search and cursor GET navigation with all authorized selectors and no primary query', async () => {
    expect.hasAssertions()
    const route = {
      pathname: '/issues',
      search: '?workspace=workspace&projectId=project-a&status=todo&cursor=previous&tag=one&tag=one&tag=two',
    }
    const data = listData()
    const view = render(issuesView(route, { ...data, page: { ...data.page, nextCursor: 'next-page' } }))
    const submissions: { method: string; action: string | null; values: FormData }[] = []
    view.container.addEventListener('submit', (event) => {
      event.preventDefault()
      const form = event.target
      assert.instanceOf(form, HTMLFormElement)
      submissions.push({
        method: form.method,
        action: form.getAttribute('action'),
        values: new FormData(form),
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    const [first] = submissions
    expect({
      method: first.method,
      action: first.action,
      cursor: first.values.get('cursor'),
      workspace: first.values.get('workspace'),
      projectId: first.values.get('projectId'),
      status: first.values.get('status'),
      tags: first.values.getAll('tag'),
    }).toStrictEqual({
      method: 'get',
      action: '/issues',
      cursor: 'next-page',
      workspace: workspace.slug,
      projectId: project.id,
      status: 'todo',
      tags: ['one', 'one', 'two'],
    })
    fireEvent.input(screen.getByRole('searchbox', { name: 'Search issues' }), {
      target: { value: 'Canonical term' },
    })
    await waitFor(() => {
      expect(submissions).toHaveLength(2)
    })
    const [, second] = submissions
    expect({
      query: second.values.get('q'),
      hasCursor: second.values.has('cursor'),
      workspace: second.values.get('workspace'),
      projectId: second.values.get('projectId'),
      tags: second.values.getAll('tag'),
    }).toStrictEqual({
      query: 'Canonical term',
      hasCursor: false,
      workspace: workspace.slug,
      projectId: project.id,
      tags: ['one', 'one', 'two'],
    })
    expect({
      hasOriginalIssue: Array.isArrayNonEmpty(screen.getAllByText('Original issue')),
      pageQueries: vi.mocked(readIssuePage).mock.calls.length,
      searchQueries: vi.mocked(searchIssues).mock.calls.length,
    }).toStrictEqual({ hasOriginalIssue: true, pageQueries: 0, searchQueries: 0 })
  })
})

describe('saved views and unload protection', () => {
  beforeEach(installIssueMatchMedia)

  test('scopes named views per user and workspace, applying only on explicit interaction', async () => {
    sessionStorage.clear()
    localStorage.clear()
    const onApply = vi.fn<(filters: SavedViewFilters) => void>()
    const filters: SavedViewFilters = {
      statuses: ['todo'],
      priorities: [],
      project: '',
      type: '',
      epicId: '',
      sprintId: '',
      hideEpics: false,
      dateField: '',
      dateFrom: '',
      dateTo: '',
    }
    const hook = renderHook(
      ({ userId, workspaceSlug }) =>
        useSavedViews({ filterProject: '', filtersBundle: filters, applyFilters: onApply }, workspaceSlug, userId),
      {
        initialProps: { userId: 'user-a', workspaceSlug: 'workspace' },
      },
    )
    act(() => {
      hook.result.current.setSaveViewName('Personal')
    })
    await act(async () => {
      await hook.result.current.doSaveView()
    })
    expect({
      saved: hook.result.current.savedViews.length,
      applied: onApply.mock.calls.length,
      local: localStorage.length,
    }).toStrictEqual({ saved: 1, applied: 0, local: 0 })
    expect(sessionStorage.key(0)).toContain('user-a:workspace:')
    act(() => {
      hook.result.current.applyView(hook.result.current.savedViews[0])
    })
    expect(onApply).toHaveBeenCalledWith(filters)
    hook.rerender({ userId: 'user-b', workspaceSlug: 'workspace' })
    const otherUserCount = hook.result.current.savedViews.length
    hook.rerender({ userId: 'user-a', workspaceSlug: 'other' })
    const otherWorkspaceCount = hook.result.current.savedViews.length
    hook.rerender({ userId: 'user-a', workspaceSlug: 'workspace' })
    expect([otherUserCount, otherWorkspaceCount, hook.result.current.savedViews.length]).toStrictEqual([0, 0, 1])
    act(() => {
      hook.result.current.deleteView('Personal')
    })
    expect(hook.result.current.savedViews).toHaveLength(0)
  })

  test('uses native unload protection only while edits are dirty', () => {
    const hook = renderHook(
      ({ dirty }) => {
        useUnsavedUnloadGuard(dirty)
      },
      {
        initialProps: { dirty: false },
      },
    )
    const clean = new Event('beforeunload', { cancelable: true })
    globalThis.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)
    hook.rerender({ dirty: true })
    const dirty = new Event('beforeunload', { cancelable: true })
    globalThis.dispatchEvent(dirty)
    expect(dirty.defaultPrevented).toBe(true)
    hook.rerender({ dirty: false })
    const saved = new Event('beforeunload', { cancelable: true })
    globalThis.dispatchEvent(saved)
    expect(saved.defaultPrevented).toBe(false)
  })
})

describe('bulk issue status refresh', () => {
  beforeEach(installIssueMatchMedia)

  test('applies bulk status changes through scoped mutations and refreshes canonical results', async () => {
    expect.hasAssertions()
    vi.mocked(updateIssue).mockResolvedValue({ ok: true, value: { ok: true } })
    const selected = issue()
    const selection = { issues: [selected] }
    render(
      <IssueBulkProvider issues={selection.issues} statuses={statuses} workspaceSlug={workspace.slug}>
        <IssueSelectionControl issue={selected} />
      </IssueBulkProvider>,
    )
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select A-1' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Bulk status' }))
    const option = await screen.findByRole('option', { name: 'Done' })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)
    await waitFor(() => {
      expect(updateIssue).toHaveBeenCalledOnce()
    })
    expect(readIssuePage).not.toHaveBeenCalled()
    expect(updateIssue).toHaveBeenCalledWith(
      expect.objectContaining({
        issueId: 'issue-a',
        workspaceSlug: workspace.slug,
        patch: { statusId: 'done' },
      }),
    )
  })
})
