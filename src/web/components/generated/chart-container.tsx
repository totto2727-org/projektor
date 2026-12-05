'use client'

import { cn } from 'cn'
import { Array, Predicate } from 'effect'
import * as React from 'react'
import * as RechartsPrimitive from 'recharts'

import { CHART_THEMES, ChartContext } from './chart-context.tsx'
import type { ChartConfig } from './chart-context.tsx'

export const ChartStyle = ({ id, config }: { id: string; config: ChartConfig }): React.JSX.Element | null => {
  const colorConfig = Object.entries(config).filter(
    ([, seriesConfig]) => Predicate.isNotNullish(seriesConfig.theme) || Predicate.isTruthy(seriesConfig.color),
  )

  if (Array.isReadonlyArrayEmpty(colorConfig)) {
    // oxlint-disable-next-line unicorn/no-null -- React renders null as the public ChartStyle empty-state contract.
    return null
  }

  return (
    <style>
      {CHART_THEMES.map(
        ({ name, prefix }) => `
${prefix} [data-chart=${id}] {
${colorConfig
  .map(([key, itemConfig]) => {
    const color = itemConfig.theme?.[name] ?? itemConfig.color
    return Predicate.isTruthy(color) ? `  --color-${key}: ${color};` : undefined
  })
  .join('\n')}
}
`,
      ).join('\n')}
    </style>
  )
}

const INITIAL_DIMENSION = { width: 320, height: 200 } as const

export const ChartContainer = ({
  id,
  className,
  children,
  config,
  initialDimension = INITIAL_DIMENSION,
  ...props
}: React.ComponentProps<'div'> & {
  config: ChartConfig
  children: React.ComponentProps<typeof RechartsPrimitive.ResponsiveContainer>['children']
  initialDimension?: {
    width: number
    height: number
  }
}): React.JSX.Element => {
  const uniqueId = React.useId()
  const chartId = `chart-${id ?? uniqueId.replaceAll(':', '')}`

  return (
    <ChartContext.Provider value={config}>
      <div
        data-slot='chart'
        data-chart={chartId}
        className={cn(
          "flex aspect-video justify-center text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border/50 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-dot[stroke='#fff']]:stroke-transparent [&_.recharts-layer]:outline-hidden [&_.recharts-polar-grid_[stroke='#ccc']]:stroke-border [&_.recharts-radial-bar-background-sector]:fill-muted [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border [&_.recharts-sector]:outline-hidden [&_.recharts-sector[stroke='#fff']]:stroke-transparent [&_.recharts-surface]:outline-hidden",
          className,
        )}
        // oxlint-disable-next-line react/jsx-props-no-spreading -- Preserve the caller's native div attributes and events.
        {...props}
      >
        <ChartStyle id={chartId} config={config} />
        <RechartsPrimitive.ResponsiveContainer initialDimension={initialDimension}>
          {children}
        </RechartsPrimitive.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  )
}
