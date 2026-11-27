'use client'
import { Predicate } from 'effect'
import type { JSX, CSSProperties } from 'react'

import { firstNonEmptyText } from '#contracts/non-empty-text.ts'
import {
  Select as PrimitiveSelect,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/generated/select.tsx'

export interface SelectOption<Value extends string = string> {
  value: Value
  label: string
  action?: { ariaLabel: string; icon?: string; onClick: () => void }
}
export interface SelectProps<Value extends string = string> {
  id?: string
  value: Value
  options: Readonly<SelectOption<Value>[]>
  onChange: (value: Value) => void
  ariaLabel: string
  disabled?: boolean
  buttonStyle?: CSSProperties
  capitalize?: boolean
  buttonClass?: string
  placeholder?: string
  class?: string
  className?: string
}

const DEFAULT_OPTION_STYLE = { textTransform: undefined }
const CAPITALIZED_OPTION_STYLE: CSSProperties = { textTransform: 'capitalize' }

const renderLegacySelectOptions = (
  options: SelectProps['options'],
  capitalize: SelectProps['capitalize'],
): JSX.Element => (
  <SelectContent align='start' alignItemWithTrigger={false}>
    {options.map((option) => (
      <SelectItem
        key={option.value}
        value={option.value}
        label={option.label}
        style={capitalize === true ? CAPITALIZED_OPTION_STYLE : DEFAULT_OPTION_STYLE}
      >
        {option.label}
      </SelectItem>
    ))}
  </SelectContent>
)

/**
 * Translate legacy options into Base UI selection. No app-owned dropdown state.
 *
 * @param {SelectProps} props The choices, selected value, change handler, and optional appearance and accessibility settings.
 * @returns {JSX.Element} The controlled Base UI select for the supplied choices.
 */
export const Select = <Value extends string = string>({
  id,
  options,
  value,
  onChange,
  ariaLabel,
  disabled,
  buttonStyle,
  capitalize,
  buttonClass,
  placeholder,
  class: legacyClass,
  className,
}: SelectProps<Value>): JSX.Element => {
  const label = options.find((option) => option.value === value)?.label ?? firstNonEmptyText(value, placeholder) ?? ''
  const renderLegacySelectTrigger = (): JSX.Element => (
    <SelectTrigger
      id={id}
      aria-label={ariaLabel}
      className={buttonClass}
      style={
        capitalize === true ? { textTransform: 'capitalize', ...buttonStyle } : (buttonStyle ?? DEFAULT_OPTION_STYLE)
      }
    >
      <SelectValue>{label}</SelectValue>
    </SelectTrigger>
  )

  return (
    <div className={[legacyClass, className].filter(Boolean).join(' ')}>
      <PrimitiveSelect<Value>
        value={value}
        disabled={disabled}
        items={options}
        onValueChange={(nextValue) => {
          if (Predicate.isNotNullish(nextValue)) {
            onChange(nextValue)
          }
        }}
      >
        {renderLegacySelectTrigger()}
        {renderLegacySelectOptions(options, capitalize)}
      </PrimitiveSelect>
    </div>
  )
}
