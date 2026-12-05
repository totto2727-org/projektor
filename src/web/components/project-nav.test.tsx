// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Function, Iterable } from 'effect'
import { renderToString } from 'react-dom/server'
import { assert, afterEach, describe, expect, test, vi } from 'vite-plus/test'

import type { RequestScope } from '#core/web/scope.ts'

import { ProjectNav } from './project-nav.tsx'

const workspace = { id: 'workspace-1', slug: 'team', name: 'Team', role: 'owner' } as const
const project = {
  id: 'project-1',
  name: 'Project',
  key: 'PROJ',
  slug: 'project',
  // oxlint-disable-next-line unicorn/no-null -- Project DTOs use null when description is absent.
  description: null,
  workspace_id: workspace.id,
  workspace_name: workspace.name,
  workspace_slug: workspace.slug,
  open_issue_count: 0,
  backlog_issue_count: 0,
  // oxlint-disable-next-line unicorn/no-null -- A null archive timestamp identifies an active project.
  archived_at: null,
  created_at: 1,
  updated_at: 1,
}
const scope: RequestScope = {
  user: { id: 'user-1', name: 'User', email: 'user@example.test' },
  workspaces: [workspace],
  projects: [project],
  selection: { kind: 'project', workspace, project },
}
const url = 'https://frontend.test/wiki/page?workspace=team&projectId=project-1'

describe('covers ProjectNav SSR width fallback', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test('keeps all scoped native links scrollable before JavaScript runs', () => {
    expect.hasAssertions()
    const container = document.createElement('div')
    container.innerHTML = renderToString(<ProjectNav scope={scope} url={url} />)
    const nav = container.querySelector('nav')
    assert(nav?.classList.contains('overflow-x-auto') === true, 'Expected a scrollable project navigation')
    const links = [...nav.querySelectorAll('a')]
    expect(links.map((link) => link.textContent)).toStrictEqual([
      'Overview',
      'Issues',
      'Wiki',
      'Sprints',
      'Epics',
      'Metrics',
      'Feedback',
    ])
    Iterable.forEach(links, (link) => {
      const linkHref = link.getAttribute('href')
      assert.exists(linkHref, 'Expected a link destination')
      const href = new URL(linkHref, url)
      expect(href.searchParams.get('workspace')).toBe('team')
      expect(href.searchParams.get('projectId')).toBe('project-1')
    })
  })

  test('does not clip the existing More popup after width measurement', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        public observe = Function.constVoid
        public disconnect = Function.constVoid
      },
    )
    render(<ProjectNav scope={scope} url={url} />)
    const nav = screen.getByRole('navigation', { name: 'Project sections' })
    expect(nav.classList.contains('overflow-x-auto')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /More/u }))
    expect(screen.getByRole('menu', { name: 'More project sections' })).toBeInstanceOf(Element)
    expect(screen.getByRole('menuitem', { name: 'Feedback' })).toBeInstanceOf(Element)
  })
})
