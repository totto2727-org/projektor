'use client'

import { cn } from 'cn'
import { Array, Predicate } from 'effect'
import * as React from 'react'
import * as RechartsPrimitive from 'recharts'

import { getPayloadConfigFromPayload, useChart } from './chart-context.tsx'
import type { ChartConfig, ChartLegendPayloadItem } from './chart-context.tsx'

interface ChartLegendRowProps {
  item: ChartLegendPayloadItem
  nameKey: string | undefined
  hideIcon: boolean
  config: ChartConfig
}

const ChartLegendRow = ({ item, nameKey, hideIcon, config }: ChartLegendRowProps): React.JSX.Element => {
  const key = String(nameKey ?? item.dataKey ?? 'value')
  const itemConfig = getPayloadConfigFromPayload(config, item, key)
  const colorStyle = React.useMemo(() => ({ backgroundColor: item.color }), [item.color])

  return (
    <div className={cn('flex items-center gap-1.5 [&>svg]:h-3 [&>svg]:w-3 [&>svg]:text-muted-foreground')}>
      {itemConfig?.icon && !hideIcon ? (
        <itemConfig.icon />
      ) : (
        <div className='h-2 w-2 shrink-0 rounded-[2px]' style={colorStyle} />
      )}
      {itemConfig?.label}
    </div>
  )
}

export const ChartLegend = RechartsPrimitive.Legend

export const ChartLegendContent = ({
  className,
  hideIcon = false,
  payload,
  verticalAlign = 'bottom',
  nameKey,
}: React.ComponentProps<'div'> & {
  hideIcon?: boolean
  nameKey?: string
} & RechartsPrimitive.DefaultLegendContentProps): React.JSX.Element | null => {
  const config = useChart()

  if (Predicate.isNullish(payload) || Array.isReadonlyArrayEmpty(payload)) {
    // oxlint-disable-next-line unicorn/no-null -- Recharts supplies this renderer at its legend boundary and expects null for an empty legend.
    return null
  }

  return (
    <div className={cn('flex items-center justify-center gap-4', verticalAlign === 'top' ? 'pb-3' : 'pt-3', className)}>
      {payload
        .filter((item) => item.type !== 'none')
        .map((item, index) => (
          <ChartLegendRow
            // oxlint-disable-next-line react/no-array-index-key -- Legend payloads can repeat or omit identifiers. Position preserves the existing icon state association.
            key={index}
            item={item}
            nameKey={nameKey}
            hideIcon={hideIcon}
            config={config}
          />
        ))}
    </div>
  )
}
