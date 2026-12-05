'use client'
import { Predicate } from 'effect'
import { useCallback, useMemo } from 'react'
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
        // oxlint-disable-next-line react/forbid-component-props -- Capitalization applies to each option in the portaled list.
        style={capitalize === true ? CAPITALIZED_OPTION_STYLE : undefined}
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
  const triggerStyle = useMemo(
    () => (capitalize === true ? { ...CAPITALIZED_OPTION_STYLE, ...buttonStyle } : buttonStyle),
    [buttonStyle, capitalize],
  )
  const handleValueChange = useCallback(
    (nextValue: Value | null) => {
      if (Predicate.isNotNullish(nextValue)) {
        onChange(nextValue)
      }
    },
    [onChange],
  )
  const renderLegacySelectTrigger = (): JSX.Element => (
    <SelectTrigger
      id={id}
      aria-label={ariaLabel}
      // oxlint-disable-next-line react/forbid-component-props -- Caller trigger classes must reach the focusable combobox separately from the wrapper.
      className={buttonClass}
      // oxlint-disable-next-line react/forbid-component-props -- The trigger displays the selected value with caller colors and optional capitalization.
      style={triggerStyle}
    >
      <SelectValue>{label}</SelectValue>
    </SelectTrigger>
  )

  return (
    <div className={[legacyClass, className].filter(Boolean).join(' ')}>
      <PrimitiveSelect<Value> value={value} disabled={disabled} items={options} onValueChange={handleValueChange}>
        {renderLegacySelectTrigger()}
        {renderLegacySelectOptions(options, capitalize)}
      </PrimitiveSelect>
    </div>
  )
}
