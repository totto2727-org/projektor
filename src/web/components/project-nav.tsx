'use client'

import { Array, Number, Predicate } from 'effect'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JSX, RefObject } from 'react'

import { isNonEmptyText } from '#contracts/non-empty-text.ts'
import type { ProjectSummary, RequestScope } from '#core/web/scope.ts'
import { scopedHref } from '@/urls.ts'

export interface ProjectNavProps {
  scope: RequestScope
  url: string
}

const TABS = [
  { label: 'Overview', path: '/projects/view' },
  { label: 'Issues', path: '/issues' },
  { label: 'Wiki', path: '/wiki' },
  { label: 'Sprints', path: '/sprints' },
  { label: 'Epics', path: '/epics' },
  { label: 'Metrics', path: '/metrics' },
  { label: 'Feedback', path: '/feedback' },
] as const
const KEY_BADGE_CLASS =
  'font-mono text-[0.72rem] font-medium px-[0.4rem] py-[0.1rem] rounded-[3px] bg-surface border border-border text-text-muted'
const TAB_BASE_CLASS =
  'inline-flex items-center shrink-0 whitespace-nowrap px-3 py-2 rounded-t-md text-sm font-medium no-underline border border-b-0 -mb-px transition-[color,background] duration-100 max-sm:px-2.5 max-sm:py-1.5 max-sm:text-[0.8125rem]'
const MORE_TRIGGER_RESERVE_PX = 84
const TAB_GAP_PX = 2
const NO_TAB_WIDTH = 0
const NO_TAB_GAPS = 0
const FIRST_TAB_INDEX = 0

const normalPath = function normalPath(pathname: string): string {
  return pathname === '/' ? pathname : pathname.replace(/\/+$/u, '') || '/'
}
const isTabActive = function isTabActive(path: string, pathname: string): boolean {
  const current = normalPath(pathname)
  return path === '/projects/view' ? current === path || current.startsWith(`${path}/`) : current === path
}
const projectTabHref = (project: ProjectSummary, scope: RequestScope): string =>
  scopedHref(
    isNonEmptyText(project.slug) ? `/projects/view/${encodeURIComponent(project.slug)}` : '/projects/view',
    scope,
  )
interface ProjectTab {
  label: string
  path: string
  href: string
}
const projectTabs = (project: ProjectSummary, scope: RequestScope): ProjectTab[] =>
  TABS.map(({ label, path }) => ({
    label,
    path,
    href: scopedHref(
      path === '/projects/view' && isNonEmptyText(project.slug)
        ? `/projects/view/${encodeURIComponent(project.slug)}`
        : path,
      scope,
    ),
  }))
const tabClass = function tabClass(active: boolean): string {
  return `${TAB_BASE_CLASS} ${active ? 'text-accent bg-bg border-border font-semibold' : 'text-text-muted border-transparent hover:text-text-base hover:bg-surface'}`
}
const visibleCount = function visibleCount(width: number, tabs: Readonly<number[]>): number {
  const total =
    tabs.reduce((sum, item) => sum + item, NO_TAB_WIDTH) +
    TAB_GAP_PX * Math.max(Number.decrement(tabs.length), NO_TAB_GAPS)
  if (total <= width) {
    return tabs.length
  }
  let used = NO_TAB_WIDTH
  const overflowIndex = tabs.findIndex((tabWidth, index) => {
    used = used + tabWidth + (index ? TAB_GAP_PX : NO_TAB_WIDTH)
    return used + TAB_GAP_PX + MORE_TRIGGER_RESERVE_PX > width
  })
  return overflowIndex < FIRST_TAB_INDEX ? tabs.length : overflowIndex
}
const projectTabGroups = (
  tabs: Readonly<ProjectTab[]>,
  width: number,
  tabWidths: number[] | undefined,
): { visible: ProjectTab[]; overflow: ProjectTab[] } => {
  const count = tabWidths && width > NO_TAB_WIDTH ? visibleCount(width, tabWidths) : tabs.length
  return { visible: tabs.slice(FIRST_TAB_INDEX, count), overflow: tabs.slice(count) }
}

const measureAfterFonts = async ({ fonts }: Partial<Pick<Document, 'fonts'>>, measure: () => void): Promise<void> => {
  const ready = fonts?.ready
  if (Predicate.isNotNullish(ready)) {
    await ready
    measure()
  }
}

interface ProjectTabMeasurement {
  width: number
  tabWidths: number[] | undefined
  navRef: RefObject<HTMLElement | null>
  measureRefs: RefObject<(HTMLAnchorElement | null)[]>
}

const useProjectTabMeasurement = (project: ProjectSummary | undefined): ProjectTabMeasurement => {
  const [width, setWidth] = useState(NO_TAB_WIDTH)
  const [tabWidths, setTabWidths] = useState<number[]>()
  const navRef = useRef<HTMLElement>(null)
  const measureRefs = useRef<(HTMLAnchorElement | null)[]>([])
  useLayoutEffect((): (() => void) | undefined => {
    const element = navRef.current
    if (!element || !project) {
      return undefined
    }
    const measure = (): void => {
      setWidth(
        element.clientWidth -
          globalThis.Number.parseFloat(getComputedStyle(element).paddingLeft || '0') -
          globalThis.Number.parseFloat(getComputedStyle(element).paddingRight || '0'),
      )
      const next = measureRefs.current.map((item) => item?.offsetWidth ?? NO_TAB_WIDTH)
      if (next.every(Boolean)) {
        setTabWidths(next)
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    void measureAfterFonts(document, measure)
    return () => {
      observer.disconnect()
    }
  }, [project])
  return { width, tabWidths, navRef, measureRefs }
}

const renderProjectOverviewLink = (project: ProjectSummary, href: string): JSX.Element => (
  <a href={href} className='no-underline'>
    <h2 className='m-0 text-[0.9375rem] max-sm:text-[0.8125rem] font-semibold text-text-base'>{project.name}</h2>
  </a>
)

interface ProjectOverflowMenu {
  moreOpen: boolean
  closeMoreMenu: () => void
  toggleMoreMenu: () => void
  moreRef: RefObject<HTMLDivElement | null>
  moreTrigger: RefObject<HTMLButtonElement | null>
  menuId: string
}

const useProjectOverflowMenu = (): ProjectOverflowMenu => {
  const [moreOpen, setMoreOpen] = useState(false)
  const closeMoreMenu = useCallback(() => {
    setMoreOpen(false)
  }, [])
  const moreRef = useRef<HTMLDivElement>(null)
  const moreTrigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  useEffect((): (() => void) | undefined => {
    if (!moreOpen) {
      return undefined
    }
    const outside = (event: MouseEvent): void => {
      if (event.target instanceof Node && moreRef.current?.contains(event.target) !== true) {
        closeMoreMenu()
      }
    }
    const onEscapeKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        closeMoreMenu()
        moreTrigger.current?.focus()
      }
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', onEscapeKey)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', onEscapeKey)
    }
  }, [moreOpen, closeMoreMenu])
  const toggleMoreMenu = (): void => {
    setMoreOpen((open) => !open)
  }
  return { moreOpen, closeMoreMenu, toggleMoreMenu, moreRef, moreTrigger, menuId }
}

/**
 * Project-family header navigation. Server scope is authoritative, and no client project lookup occurs.
 *
 * @param {ProjectNavProps} props The server-selected request scope and the current URL.
 * @returns {JSX.Element} The scoped project navigation with overflow controls when needed.
 */
export const ProjectNav = ({ scope, url }: ProjectNavProps): JSX.Element => {
  const { moreOpen, closeMoreMenu, toggleMoreMenu, moreRef, moreTrigger, menuId } = useProjectOverflowMenu()
  const pathname = normalPath(new URL(url, 'http://projektor.local').pathname)
  const project = scope.selection.kind === 'project' ? scope.selection.project : undefined
  const workspace = scope.selection.kind === 'project' ? scope.selection.workspace : undefined
  const { width, tabWidths, navRef, measureRefs } = useProjectTabMeasurement(project)
  const tabs = useMemo(() => (project ? projectTabs(project, scope) : []), [project, scope])
  if (!project || !workspace) {
    return (
      <p role='alert' className='text-danger-text px-3 py-2 text-sm'>
        Choose a project from <a href='/'>Projects</a>.
      </p>
    )
  }
  const { visible, overflow } = projectTabGroups(tabs, width, tabWidths)
  const activeOverflow = overflow.some((tab) => isTabActive(tab.path, pathname))
  const overviewHref = projectTabHref(project, scope)

  const renderProjectOverflowMenu = (): JSX.Element => (
    <div ref={moreRef} className='relative inline-flex items-center shrink-0'>
      <button
        ref={moreTrigger}
        type='button'
        className={tabClass(activeOverflow || moreOpen)}
        aria-haspopup='menu'
        aria-expanded={moreOpen}
        aria-controls={moreOpen ? menuId : undefined}
        aria-current={activeOverflow ? 'true' : undefined}
        onClick={toggleMoreMenu}
      >
        More <span aria-hidden='true'>▾</span>
      </button>
      {moreOpen && (
        <div
          id={menuId}
          role='menu'
          aria-label='More project sections'
          className='absolute right-0 top-full z-10 mt-1 flex min-w-[10rem] flex-col rounded-md border border-border bg-bg py-1 shadow-md'
        >
          {overflow.map((tab) => {
            const active = isTabActive(tab.path, pathname)
            return (
              <a
                key={tab.path}
                role='menuitem'
                href={tab.href}
                className='flex min-h-11 items-center gap-1.5 px-3 text-sm font-medium text-text-base no-underline hover:bg-surface'
                aria-current={active ? 'page' : undefined}
                onClick={closeMoreMenu}
              >
                {tab.label}
              </a>
            )
          })}
        </div>
      )}
    </div>
  )

  return (
    <div className='projektor-project-nav border-b border-border bg-nav-bg'>
      <div className='flex items-center gap-2 px-6 pt-3 pb-[0.375rem] max-sm:px-3 max-sm:pt-1.5 max-sm:pb-1'>
        {renderProjectOverviewLink(project, overviewHref)}
        <span className={KEY_BADGE_CLASS}>{project.key}</span>
      </div>
      <nav
        ref={navRef}
        /*
         * Before client measurement, every server-rendered link remains reachable
         * through native scrolling without widening the document. The measured
         * More menu keeps visible overflow so its popup is not clipped.
         */
        className={`flex flex-nowrap items-center gap-0.5 px-5 max-sm:px-3 ${Array.isArrayEmpty(overflow) ? 'overflow-x-auto' : ''}`}
        aria-label='Project sections'
      >
        {visible.map((tab, index) => {
          const active = isTabActive(tab.path, pathname)
          return (
            <a
              key={tab.path}
              ref={(element) => {
                measureRefs.current[index] = element
              }}
              href={tab.href}
              className={tabClass(active)}
              aria-current={active ? 'page' : undefined}
            >
              {tab.label}
            </a>
          )
        })}
        {Array.isArrayNonEmpty(overflow) && renderProjectOverflowMenu()}
      </nav>
    </div>
  )
}
