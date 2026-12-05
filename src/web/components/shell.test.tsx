// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Function, Iterable, Predicate } from 'effect'
import { renderToString } from 'react-dom/server'
import { afterEach, assert, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import type { RequestScope } from '#core/web/scope.ts'
import pkg from '#package-metadata'
import { project as fixtureProject } from '@/features/issues/test/fixtures.ts'

import { Shell } from './shell.tsx'

const workspace = { id: 'workspace-1', slug: 'team', name: 'Team', role: 'owner' } as const
const scope: RequestScope = {
  user: { id: 'user-1', name: 'User', email: 'user@example.test' },
  workspaces: [workspace],
  projects: [],
  selection: { kind: 'workspace', workspace },
}
const projectScope: RequestScope = {
  ...scope,
  selection: {
    kind: 'project',
    workspace,
    project: { ...fixtureProject, workspace_id: workspace.id, workspace_slug: workspace.slug },
  },
}

const viewport = function viewport(width: number): void {
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width') && width < 768,
    media: query,
    addEventListener: Function.constVoid,
    removeEventListener: Function.constVoid,
  }))
}

const renderShellMarkup = (shell: Parameters<typeof renderToString>[0]): HTMLDivElement => {
  const element = document.createElement('div')
  element.innerHTML = renderToString(shell)
  return element
}

const associatedForm = (control: HTMLElement): HTMLFormElement => {
  assert.instanceOf(control, HTMLButtonElement)
  const { form } = control
  assert.isNotNull(form)
  return form
}
const clickWithoutNavigation = (link: HTMLElement): void => {
  // Jsdom cannot navigate. The Shell's real close-on-navigation handler must still receive the click.
  link.addEventListener('click', (event) => {
    event.preventDefault()
  })
  fireEvent.click(link)
}

const setUp = (): void => {
  localStorage.clear()
  viewport(1440)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      public observe = Function.constVoid
      public unobserve = Function.constVoid
      public disconnect = Function.constVoid
    },
  )
}
const tearDown = (): void => {
  cleanup()
  localStorage.clear()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.density
  delete document.documentElement.dataset.sidebar
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
}

describe('generated Base UI Shell', () => {
  beforeEach(setUp)

  afterEach(tearDown)

  test('reads the preserved application version from the single private root package', () => {
    expect(pkg.private).toBe(true)
    expect(pkg.version).toBe('0.7.6')
  })

  test('server renders generated sidebar landmarks and request-local workspace links', () => {
    expect.hasAssertions()
    const element = renderShellMarkup(
      <Shell scope={scope} pathname='/settings/groups'>
        <h1>Groups</h1>
      </Shell>,
    )
    expect({
      wrapper: Boolean(element.querySelector('[data-slot="sidebar-wrapper"]')),
      main: element.querySelector('main[data-slot="sidebar-inset"]')?.id,
      legacy: Boolean(element.querySelector('.app-main, .drawer-overlay, .sidebar')),
    }).toStrictEqual({ wrapper: true, main: 'main-content', legacy: false })
    const links = element.querySelectorAll('[data-slot="sidebar-menu-button"]')
    expect(links).toHaveLength(5)
    Iterable.forEach(links, (link) => {
      const href = link.getAttribute('href')
      assert.isNotNull(href)
      expect(new URL(href, 'https://app.test').searchParams.get('workspace')).toBe('team')
    })
    expect(element.querySelector('a[aria-current="page"]')?.textContent).toBe('Groups')
    expect(element.textContent).toContain(`v${pkg.version}`)
  })

  test('retains a native login POST and the exact server return URL', () => {
    render(
      <Shell
        // oxlint-disable-next-line unicorn/no-null -- An unauthenticated SSR request supplies a null scope.
        scope={null}
        pathname='/help'
        returnTo='/help?workspace=team'
      >
        <h1>Help</h1>
      </Shell>,
    )
    const { form } = screen.getByRole<HTMLButtonElement>('button', { name: 'Log in' })
    assert.isNotNull(form)
    expect(form.getAttribute('method')).toBe('post')
    expect(form.getAttribute('action')).toBe('/auth/session')
    expect(new FormData(form).get('action')).toBe('login')
    expect(new FormData(form).get('redirect_url')).toBe('/help?workspace=team')
  })

  test('server renders a workspace-wide Issues entry even while a project is selected', () => {
    const element = renderShellMarkup(
      <Shell
        scope={projectScope}
        pathname='/issues'
        returnTo='/issues?workspace=team&projectId=project-a&assignee=user-1'
      >
        <h1>Issues</h1>
      </Shell>,
    )
    const link = [...element.querySelectorAll('a')].find((entry) => entry.textContent === 'Issues')
    expect(link?.getAttribute('href')).toBe('/issues?workspace=team')
    expect(link?.getAttribute('aria-current')).toBe('page')
  })
})

describe('covers workspace-wide navigation at different viewport widths', () => {
  beforeEach(setUp)
  afterEach(tearDown)

  test.each([
    [1440, Function.constVoid, Function.constVoid],
    [
      390,
      async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Toggle Sidebar' }))
        await screen.findByRole('dialog', { name: 'Sidebar' })
      },
      clickWithoutNavigation,
    ],
  ] as const)(
    'offers native workspace-wide Issues navigation without project or assignee leakage at %spx',
    async (width, open, follow) => {
      expect.hasAssertions()
      viewport(width)
      render(
        <Shell
          scope={projectScope}
          pathname='/issues'
          returnTo='/issues?workspace=team&projectId=project-a&assignee=user-1&review=fixing'
        >
          <h1>Scoped issues</h1>
        </Shell>,
      )
      await open()
      const link = screen.getByRole('link', { name: 'Issues' })
      expect(link.getAttribute('href')).toBe('/issues?workspace=team')
      expect(link.getAttribute('aria-current')).toBe('page')
      expect(link.tagName).toBe('A')
      link.focus()
      expect(document.activeElement).toBe(link)
      follow(link)
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Sidebar' })).toBeNull()
      })
    },
  )
})

describe('shell interactions and preferences', () => {
  beforeEach(setUp)

  afterEach(tearDown)

  test('uses the generated portal menu while auth controls stay associated with persistent native forms', async () => {
    expect.hasAssertions()
    render(
      <Shell scope={scope} pathname='/settings/groups' returnTo='/settings/groups?workspace=team'>
        <h1>Groups</h1>
      </Shell>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Account: User' }))
    const refresh = await screen.findByRole('menuitem', {
      name: 'Refresh session',
    })
    const logout = screen.getByRole('menuitem', { name: 'Log out' })
    const refreshForm = associatedForm(refresh)
    const logoutForm = associatedForm(logout)
    expect({
      inMenu: Boolean(refreshForm.closest('[data-slot="dropdown-menu-content"]')),
      method: logoutForm.getAttribute('method'),
      returnUrl: new FormData(refreshForm).get('redirect_url'),
      action: new FormData(logoutForm).get('action'),
    }).toStrictEqual({ inMenu: false, method: 'post', returnUrl: '/settings/groups?workspace=team', action: 'logout' })
    const submit = vi.fn<(event: Event) => void>((event: Event) => {
      event.preventDefault()
    })
    refreshForm.addEventListener('submit', submit)
    fireEvent.click(refresh)
    expect(submit).toHaveBeenCalledOnce()
    await waitFor(() => {
      expect(screen.queryByRole('menuitem', { name: 'Refresh session' })).toBeNull()
    })
    expect(document.querySelector(`[id="${refreshForm.id}"]`)).toBe(refreshForm)
  })

  test('lets the generated provider collapse desktop navigation and persist cosmetic preferences', () => {
    const { container } = render(
      <Shell scope={scope} pathname='/'>
        <h1>Projects</h1>
      </Shell>,
    )
    fireEvent.keyDown(globalThis.window, { key: 'b', ctrlKey: true })
    expect(container.querySelector('[data-slot="sidebar"][data-state="collapsed"]')).not.toBeNull()
    const preferences = localStorage.getItem('prefs')
    assert.isNotNull(preferences)
    const stored: unknown = JSON.parse(preferences)
    assert(Predicate.isObject(stored))
    expect(stored.sidebar).toBe('collapsed')
    expect(Object.keys(stored).toSorted()).toStrictEqual(['density', 'sidebar', 'theme'])
  })

  test('opens and dismisses the generated mobile Sheet, not a manual drawer', async () => {
    expect.hasAssertions()
    viewport(390)
    render(
      <Shell scope={scope} pathname='/'>
        <h1>Projects</h1>
      </Shell>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Toggle Sidebar' }))
    const dialog = await screen.findByRole('dialog', { name: 'Sidebar' })
    expect(dialog.dataset.mobile).toBe('true')
    const link = screen.getByRole('link', { name: 'My Issues' })
    expect(link.getAttribute('href')).toBe('/my-issues?workspace=team')
    clickWithoutNavigation(link)
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Sidebar' })).toBeNull()
    })
  })

  test("leaves Wiki full bleed while other pages use the shell's one content gutter", () => {
    const { container, rerender } = render(
      <Shell scope={scope} pathname='/wiki/page'>
        <div>Wiki</div>
      </Shell>,
    )
    expect(container.querySelector<HTMLDivElement>('.projektor-page-content')?.dataset.fullBleed).toBe('true')
    rerender(
      <Shell scope={scope} pathname='/help'>
        <div className='page-container'>Help</div>
      </Shell>,
    )
    const content = container.querySelector('.projektor-page-content')
    assert.instanceOf(content, HTMLDivElement)
    expect(Object.hasOwn(content.dataset, 'fullBleed')).toBe(false)
  })
})
