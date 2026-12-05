import type { CSSProperties } from 'react'

export const PRIORITY_OPTIONS = (['urgent', 'high', 'medium', 'low', 'none'] as const).map((priority) => ({
  label: priority,
  value: priority,
}))

const priorityStyles = (priority: string): { badge: CSSProperties; button: CSSProperties } => {
  const badge = {
    background: `var(--priority-${priority}-bg, var(--priority-low-bg))`,
    color: `var(--priority-${priority}-text, var(--text-muted))`,
  }
  return { badge, button: { ...badge, fontWeight: 500, borderColor: 'transparent' } }
}

const knownPriorityStyles = new Map<string, ReturnType<typeof priorityStyles>>(
  PRIORITY_OPTIONS.map(({ value }) => [value, priorityStyles(value)]),
)

export const issuePriorityStyles = (priority: string): ReturnType<typeof priorityStyles> =>
  knownPriorityStyles.get(priority) ?? priorityStyles(priority)
