'use client'

import { Data, Predicate } from 'effect'
import * as React from 'react'
import type * as RechartsPrimitive from 'recharts'
import type { TooltipValueType } from 'recharts'

export const CHART_THEMES = [
  { name: 'light', prefix: '' },
  { name: 'dark', prefix: '.dark' },
] as const

export type ChartThemeName = (typeof CHART_THEMES)[number]['name']
type TooltipNameType = number | string

export type ChartConfig = Record<
  string,
  {
    label?: React.ReactNode
    icon?: React.ComponentType
  } & ({ color?: string; theme?: never } | { color?: never; theme: Record<ChartThemeName, string> })
>

export type ChartTooltipPayloadItem = NonNullable<
  RechartsPrimitive.DefaultTooltipContentProps<TooltipValueType, TooltipNameType>['payload']
>[number]

export type ChartLegendPayloadItem = NonNullable<RechartsPrimitive.DefaultLegendContentProps['payload']>[number]

export const ChartContext = React.createContext<ChartConfig | undefined>(undefined)

class MissingChartContextError extends Data.TaggedError('MissingChartContextError')<{ message: string }> {}

export const useChart = function useChart(): ChartConfig {
  const context = React.useContext(ChartContext)

  if (Predicate.isNullish(context)) {
    throw new MissingChartContextError({ message: 'useChart must be used within a <ChartContainer />' })
  }

  return context
}

const selectConfigLabel = function selectConfigLabel(payload: object, nested: unknown, key: string): string {
  const label: unknown = key in payload ? Reflect.get(payload, key) : undefined
  if (Predicate.isString(label)) {
    return label
  }
  const nestedLabel: unknown = Predicate.isObjectOrArray(nested) && key in nested ? Reflect.get(nested, key) : undefined
  return Predicate.isString(nestedLabel) ? nestedLabel : key
}

export const getPayloadConfigFromPayload = function getPayloadConfigFromPayload(
  config: ChartConfig,
  payload: unknown,
  key: string,
): ChartConfig[string] | undefined {
  if (!Predicate.isObjectOrArray(payload)) {
    return undefined
  }

  const configLabelKey = selectConfigLabel(payload, 'payload' in payload ? payload.payload : undefined, key)
  return configLabelKey in config ? config[configLabelKey] : config[key]
}

// Recharts leaves the original series datum untyped; accept only CSS-compatible fill values.
export const readSeriesFill = function readSeriesFill(datum: unknown): string | number | undefined {
  const fill: unknown = Predicate.isObjectKeyword(datum) ? Reflect.get(datum, 'fill') : undefined
  return Predicate.isString(fill) || Predicate.isNumber(fill) ? fill : undefined
}
