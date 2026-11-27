import { Predicate } from 'effect'
import type { JSX, ReactNode } from 'react'

import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
  EmptyMedia,
} from '@/components/generated/empty.tsx'

export interface EmptyStateProps {
  title: string
  description?: string
  action?: ReactNode
  icon?: ReactNode
  class?: string
  className?: string
}
export const EmptyState = ({
  title,
  description = '',
  action,
  icon,
  class: legacyClass,
  className,
}: EmptyStateProps): JSX.Element => (
  <Empty className={['py-12', legacyClass, className].filter(Boolean).join(' ')}>
    <EmptyHeader>
      {Predicate.isTruthy(icon) ? <EmptyMedia>{icon}</EmptyMedia> : icon}
      <EmptyTitle>{title}</EmptyTitle>
      {description && <EmptyDescription>{description}</EmptyDescription>}
    </EmptyHeader>
    {Predicate.isTruthy(action) ? <EmptyContent>{action}</EmptyContent> : action}
  </Empty>
)
