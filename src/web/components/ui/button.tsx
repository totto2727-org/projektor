import { Struct } from 'effect'
import type { JSX, AnchorHTMLAttributes, ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react'

import { buttonVariants } from '@/components/generated/button-variants.ts'
import { Button as PrimitiveButton } from '@/components/generated/button.tsx'

interface CommonProps {
  variant?: 'primary' | 'outline' | 'danger'
  size?: 'sm'
  class?: string
  className?: string
  style?: CSSProperties
  children: ReactNode
}
export type ButtonProps = CommonProps &
  (
    | ({ as?: 'button'; href?: never } & ButtonHTMLAttributes<HTMLButtonElement>)
    | ({ as: 'a'; href: string } & AnchorHTMLAttributes<HTMLAnchorElement>)
    | { as: 'span'; href?: never }
  )

const adapterKeys = [
  'as',
  'href',
  'class',
  'className',
  'style',
  'children',
  'variant',
  'size',
] satisfies (keyof ButtonProps)[]

const buttonVariant = (variant: CommonProps['variant']): 'destructive' | 'outline' | 'default' => {
  if (variant === 'danger') {
    return 'destructive'
  }
  return variant === 'outline' ? 'outline' : 'default'
}
/**
 * Compatibility props only. Base UI owns button interaction and native form semantics.
 *
 * @param {ButtonProps} props The element kind, presentation, content, and native button or link attributes.
 * @returns {JSX.Element} The chosen button, anchor, or span with the configured presentation.
 */
export const Button = (props: ButtonProps): JSX.Element => {
  const { variant, size, as = 'button', class: legacyClass, className, style, children } = props
  const classes = [as !== 'button' && buttonVariants({ variant: buttonVariant(variant), size }), legacyClass, className]
    .filter(Boolean)
    .join(' ')
  if (props.as === 'span') {
    return (
      <span className={classes} style={style}>
        {children}
      </span>
    )
  }
  if (props.as === 'a') {
    return (
      // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward native link attributes and events before setting the adapter href and presentation.
      <a {...Struct.omit(props, adapterKeys)} href={props.href} className={classes} style={style}>
        {children}
      </a>
    )
  }
  return (
    <PrimitiveButton
      // oxlint-disable-next-line react/jsx-props-no-spreading -- Forward native button attributes and handlers before applying the adapter defaults.
      {...Struct.omit(props, adapterKeys)}
      type={props.type ?? 'button'}
      variant={buttonVariant(variant)}
      size={size}
      // oxlint-disable-next-line react/forbid-component-props -- The generated button merges the adapter classes with its size and variant classes.
      className={classes}
      // oxlint-disable-next-line react/forbid-component-props -- Forward caller styling to the interactive button just as anchor and span modes do.
      style={style}
    >
      {children}
    </PrimitiveButton>
  )
}
