'use client'

import { cn } from 'cn'
import { Array, Predicate } from 'effect'
import * as React from 'react'
import * as RechartsPrimitive from 'recharts'
import type { TooltipValueType } from 'recharts'

import { getPayloadConfigFromPayload, readSeriesFill, useChart } from './chart-context.tsx'
import type { ChartConfig, ChartTooltipPayloadItem } from './chart-context.tsx'

type TooltipNameType = number | string

type ChartTooltipContentProps = React.ComponentProps<typeof RechartsPrimitive.Tooltip> &
  React.ComponentProps<'div'> & {
    hideLabel?: boolean
    hideIndicator?: boolean
    indicator?: 'line' | 'dot' | 'dashed'
    nameKey?: string
    labelKey?: string
  } & Omit<RechartsPrimitive.DefaultTooltipContentProps<TooltipValueType, TooltipNameType>, 'accessibilityLayer'>

type ChartTooltipLabelOptions = Pick<
  ChartTooltipContentProps,
  'hideLabel' | 'label' | 'labelFormatter' | 'labelClassName' | 'payload' | 'labelKey'
>

interface TooltipLabelRenderOptions extends Omit<ChartTooltipLabelOptions, 'hideLabel' | 'payload'> {
  payload: NonNullable<ChartTooltipLabelOptions['payload']>
}

const renderTooltipLabel = function renderTooltipLabel(
  config: ChartConfig,
  { label, labelFormatter, labelClassName, payload, labelKey }: TooltipLabelRenderOptions,
): React.JSX.Element | undefined {
  const [item] = payload
  const key = String(labelKey ?? (Predicate.isNullish(item) ? 'value' : (item.dataKey ?? item.name ?? 'value')))
  const itemConfig = getPayloadConfigFromPayload(config, item, key)
  const value =
    !Predicate.isTruthy(labelKey) && Predicate.isString(label) ? (config[label]?.label ?? label) : itemConfig?.label

  if (labelFormatter) {
    return <div className={cn('font-medium', labelClassName)}>{labelFormatter(value, payload)}</div>
  }

  return Predicate.isTruthy(value) ? <div className={cn('font-medium', labelClassName)}>{value}</div> : undefined
}

const useTooltipLabel = function useTooltipLabel(
  config: ChartConfig,
  { hideLabel, label, labelFormatter, labelClassName, payload, labelKey }: ChartTooltipLabelOptions,
): React.JSX.Element | undefined {
  return React.useMemo(
    () =>
      hideLabel === true || Predicate.isNullish(payload) || Array.isReadonlyArrayEmpty(payload)
        ? undefined
        : renderTooltipLabel(config, { label, labelFormatter, labelClassName, payload, labelKey }),
    [label, labelFormatter, payload, hideLabel, labelClassName, config, labelKey],
  )
}

type ChartTooltipIndicatorStyle = React.CSSProperties & {
  '--color-bg'?: string | number
  '--color-border'?: string | number
}

const createTooltipIndicatorStyle = (indicatorColor: string | number | undefined): ChartTooltipIndicatorStyle => ({
  '--color-bg': indicatorColor,
  '--color-border': indicatorColor,
})

interface ChartTooltipRowProps {
  item: ChartTooltipPayloadItem
  index: number
  indicator: 'line' | 'dot' | 'dashed'
  hideIndicator: boolean
  nestLabel: boolean
  tooltipLabel: React.JSX.Element | undefined
  color: string | number | undefined
  nameKey: string | undefined
  formatter: ChartTooltipContentProps['formatter']
  config: ChartConfig
}

interface ChartTooltipDetailsProps {
  item: ChartTooltipPayloadItem
  itemConfig: ReturnType<typeof getPayloadConfigFromPayload>
  nestLabel: boolean
  tooltipLabel: React.JSX.Element | undefined
}

const ChartTooltipDetails = ({
  item,
  itemConfig,
  nestLabel,
  tooltipLabel,
}: ChartTooltipDetailsProps): React.JSX.Element => (
  <div className={cn('flex flex-1 justify-between leading-none', nestLabel ? 'items-end' : 'items-center')}>
    <div className='grid gap-1.5'>
      {nestLabel ? tooltipLabel : undefined}
      <span className='text-muted-foreground'>{itemConfig?.label ?? item.name}</span>
    </div>
    {Predicate.isNotNullish(item.value) && (
      <span className='font-mono font-medium text-foreground tabular-nums'>
        {Predicate.isNumber(item.value) ? item.value.toLocaleString() : String(item.value)}
      </span>
    )}
  </div>
)

interface ChartTooltipIndicatorProps {
  indicator: 'line' | 'dot' | 'dashed'
  hideIndicator: boolean
  nestLabel: boolean
  indicatorStyle: ChartTooltipIndicatorStyle
}

const ChartTooltipIndicator = ({
  indicator,
  hideIndicator,
  nestLabel,
  indicatorStyle,
}: ChartTooltipIndicatorProps): React.JSX.Element | undefined =>
  hideIndicator ? undefined : (
    <div
      className={cn('shrink-0 rounded-[2px] border-(--color-border) bg-(--color-bg)', {
        'h-2.5 w-2.5': indicator === 'dot',
        'w-1': indicator === 'line',
        'w-0 border-[1.5px] border-dashed bg-transparent': indicator === 'dashed',
        'my-0.5': nestLabel && indicator === 'dashed',
      })}
      style={indicatorStyle}
    />
  )

type TooltipFormatResult = { hasFormatter: true; content: React.ReactNode } | { hasFormatter: false }

const formatTooltipItem = function formatTooltipItem(
  formatter: ChartTooltipRowProps['formatter'],
  item: ChartTooltipPayloadItem,
  index: number,
): TooltipFormatResult {
  if (Predicate.isNullish(formatter) || Predicate.isNullish(item.value) || !Predicate.isTruthy(item.name)) {
    return { hasFormatter: false }
  }

  return {
    hasFormatter: true,
    // oxlint-disable-next-line typescript/no-unsafe-argument -- Preserve the original Recharts datum forwarded to the existing formatter payload parameter.
    content: formatter(item.value, item.name, item, index, item.payload),
  }
}

const ChartTooltipRow = ({
  item,
  index,
  indicator,
  hideIndicator,
  nestLabel,
  tooltipLabel,
  color,
  nameKey,
  formatter,
  config,
}: ChartTooltipRowProps): React.JSX.Element => {
  const key = String(nameKey ?? item.name ?? item.dataKey ?? 'value')
  const itemConfig = getPayloadConfigFromPayload(config, item, key)
  const indicatorColor = color ?? readSeriesFill(item.payload) ?? item.color
  const indicatorStyle = React.useMemo(() => createTooltipIndicatorStyle(indicatorColor), [indicatorColor])
  const formatted = formatTooltipItem(formatter, item, index)

  return (
    <div
      className={cn(
        'flex w-full flex-wrap items-stretch gap-2 [&>svg]:h-2.5 [&>svg]:w-2.5 [&>svg]:text-muted-foreground',
        indicator === 'dot' && 'items-center',
      )}
    >
      {formatted.hasFormatter ? (
        formatted.content
      ) : (
        <>
          {Predicate.isNotNullish(itemConfig?.icon) ? (
            <itemConfig.icon />
          ) : (
            <ChartTooltipIndicator
              indicator={indicator}
              hideIndicator={hideIndicator}
              nestLabel={nestLabel}
              indicatorStyle={indicatorStyle}
            />
          )}
          <ChartTooltipDetails item={item} itemConfig={itemConfig} nestLabel={nestLabel} tooltipLabel={tooltipLabel} />
        </>
      )}
    </div>
  )
}

export const ChartTooltip = RechartsPrimitive.Tooltip

export const ChartTooltipContent = ({
  active,
  payload,
  className,
  indicator = 'dot',
  hideLabel = false,
  hideIndicator = false,
  label,
  labelFormatter,
  labelClassName,
  formatter,
  color,
  nameKey,
  labelKey,
}: ChartTooltipContentProps): React.JSX.Element | null => {
  const config = useChart()
  const tooltipLabel = useTooltipLabel(config, { hideLabel, label, labelFormatter, labelClassName, payload, labelKey })

  if (active !== true || Predicate.isNullish(payload) || Array.isReadonlyArrayEmpty(payload)) {
    // oxlint-disable-next-line unicorn/no-null -- Recharts supplies this renderer at its tooltip boundary and expects null for an inactive or empty tooltip.
    return null
  }

  // oxlint-disable-next-line eslint/no-magic-numbers -- Recharts' single-row tooltip nests its label in that row.
  const nestLabel = payload.length === 1 && indicator !== 'dot'

  return (
    <div
      className={cn(
        'grid min-w-32 items-start gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl',
        className,
      )}
    >
      {nestLabel ? undefined : tooltipLabel}
      <div className='grid gap-1.5'>
        {payload
          .filter((item) => item.type !== 'none')
          .map((item, index) => (
            <ChartTooltipRow
              key={item.graphicalItemId}
              item={item}
              index={index}
              indicator={indicator}
              hideIndicator={hideIndicator}
              nestLabel={nestLabel}
              tooltipLabel={tooltipLabel}
              color={color}
              nameKey={nameKey}
              formatter={formatter}
              config={config}
            />
          ))}
      </div>
    </div>
  )
}
