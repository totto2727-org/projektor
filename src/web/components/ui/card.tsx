import { Struct } from 'effect'
import type { JSX, AnchorHTMLAttributes, CSSProperties, HTMLAttributes, ReactNode } from 'react'

import { Card as PrimitiveCard } from '@/components/generated/card.tsx'

export type CardProps =
  | ({
      as?: 'div'
      href?: never
      interactive?: boolean
      class?: string
      className?: string
      style?: CSSProperties
      children: ReactNode
    } & HTMLAttributes<HTMLDivElement>)
  | ({
      as: 'a'
      href: string
      interactive?: boolean
      class?: string
      className?: string
      style?: CSSProperties
      children: ReactNode
    } & AnchorHTMLAttributes<HTMLAnchorElement>)

const adapterKeys = [
  'as',
  'href',
  'class',
  'className',
  'style',
  'children',
  'interactive',
] satisfies (keyof CardProps)[]

export const Card = (props: CardProps): JSX.Element => {
  const { as = 'div', interactive = false, class: legacyClass, className, style, children } = props
  const classes = [
    'p-4',
    as === 'a' && 'no-underline',
    interactive && 'transition-all duration-150 hover:border-accent hover:-translate-y-px',
    legacyClass,
    className,
  ]
    .filter(Boolean)
    .join(' ')
  if (props.as === 'a') {
    return (
      <a
        // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward caller attributes and events to the selected card element before applying its presentation.
        {...Struct.omit(props, adapterKeys)}
        href={props.href}
        className={classes}
        style={style}
      >
        <PrimitiveCard
          // oxlint-disable-next-line react/forbid-component-props -- The card inside a link owns its content padding separately from the clickable anchor.
          className='p-4'
        >
          {children}
        </PrimitiveCard>
      </a>
    )
  }
  return (
    <PrimitiveCard
      // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward caller attributes and events to the selected card element before applying its presentation.
      {...Struct.omit(props, adapterKeys)}
      // oxlint-disable-next-line react/forbid-component-props -- Card padding, hover feedback and caller classes belong to the generated card surface.
      className={classes}
      // oxlint-disable-next-line react/forbid-component-props -- The div-mode card surface receives the same caller style as the link-mode anchor.
      style={style}
    >
      {children}
    </PrimitiveCard>
  )
}
