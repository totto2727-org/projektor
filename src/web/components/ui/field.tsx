import { Predicate } from 'effect'
import type { JSX, ReactNode } from 'react'

import { Field as PrimitiveField, FieldLabel, FieldDescription, FieldError } from '@/components/generated/field.tsx'

export interface FieldProps {
  label: ReactNode
  htmlFor: string
  required?: boolean
  help?: ReactNode
  hint?: ReactNode
  error?: ReactNode
  class?: string
  className?: string
  children: ReactNode
}

export const Field = ({
  label,
  htmlFor,
  required = false,
  help,
  hint,
  error,
  class: legacyClass,
  className,
  children,
}: FieldProps): JSX.Element => {
  const description = help ?? hint
  const invalid = Predicate.isTruthy(error)
  const helpText = Predicate.isTruthy(description) ? <FieldDescription>{description}</FieldDescription> : description
  return (
    <PrimitiveField
      data-invalid={invalid || undefined}
      // oxlint-disable-next-line react/forbid-component-props -- Apply field spacing and caller classes to the root grouping its label, control and message.
      className={['mb-3', legacyClass, className].filter(Boolean).join(' ')}
    >
      <FieldLabel htmlFor={htmlFor}>
        {label}
        {required && (
          <span aria-hidden='true' className='text-accent'>
            {' '}
            *
          </span>
        )}
      </FieldLabel>
      {children}
      {invalid ? <FieldError>{error}</FieldError> : helpText}
    </PrimitiveField>
  )
}
